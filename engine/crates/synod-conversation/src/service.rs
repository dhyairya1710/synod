use crate::{
    model::{PromptMessage, Record, clean, prompt},
    store::{self, Store},
    *,
};
use chrono::Utc;
use std::{
    collections::{HashMap, VecDeque},
    path::PathBuf,
    sync::{Arc, Mutex},
    time::Duration,
};
use tokio::{
    sync::{Notify, broadcast, watch},
    time::{sleep, timeout},
};

const MAX_JOBS: usize = 4;
type Completion = watch::Receiver<Option<Result<()>>>;

pub struct Feed {
    initial: VecDeque<Event>,
    events: Option<broadcast::Receiver<Event>>,
    gap: bool,
}

impl Feed {
    pub async fn next(&mut self) -> Option<Event> {
        if let Some(event) = self.initial.pop_front() {
            return Some(event);
        }
        let events = self.events.as_mut()?;
        loop {
            match events.recv().await {
                Ok(Event::Delta { .. }) if self.gap => continue,
                Ok(event) => return Some(event),
                Err(broadcast::error::RecvError::Lagged(_)) => self.gap = true,
                Err(broadcast::error::RecvError::Closed) => return None,
            }
        }
    }
}

struct Job {
    id: Uuid,
    live: Arc<Mutex<Message>>,
    events: broadcast::Sender<Event>,
    cancel: watch::Sender<bool>,
    done: Completion,
}
impl Job {
    fn cancel(&self) -> Completion {
        self.cancel.send_replace(true);
        self.done.clone()
    }
    fn snapshot(&self) -> Message {
        self.live.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }
}

#[derive(Default)]
struct State {
    db: Option<Store>,
    jobs: HashMap<Uuid, Job>,
    closed: bool,
}

impl State {
    fn db(&self) -> Result<&Store> {
        self.db.as_ref().ok_or(Error::Storage)
    }
    fn record(&self, id: Uuid) -> Result<Record> {
        let mut r = self.db()?.read(id)?;
        if let Some(last) = r
            .messages
            .last_mut()
            .filter(|m| m.status == Status::Streaming)
        {
            if let Some(job) = self.jobs.get(&id) {
                if job.id != last.id {
                    return Err(Error::CorruptRecord);
                }
                *last = job.snapshot();
            } else {
                // Exclusive ownership and no matching job imply a previous host died.
                last.status = Status::Stopped;
                self.db()?.write(&r, false)?;
            }
        }
        Ok(r)
    }

    fn feed(&self, r: &Record, index: usize) -> Result<Feed> {
        let user = r.messages[2 * index].clone();
        let mut reply = r.messages[2 * index + 1].clone();
        let events = if reply.status == Status::Streaming {
            let job = self.jobs.get(&r.summary.id).ok_or(Error::Storage)?;
            // Snapshot and subscribe under the same lock used to publish deltas.
            let live = job.live.lock().unwrap_or_else(|e| e.into_inner());
            reply = live.clone();
            Some(job.events.subscribe())
        } else {
            None
        };
        let message_id = reply.id;
        let mut initial = VecDeque::from([
            Event::Message { message: user },
            Event::Message { message: reply },
        ]);
        if let Some(error) = r.requests[index].error {
            initial.push_back(Event::failure(r.summary.id, message_id, error));
        }
        Ok(Feed {
            initial,
            events,
            gap: false,
        })
    }
}

#[derive(Clone)]
pub struct Service {
    state: Arc<tokio::sync::Mutex<State>>,
    root: Option<PathBuf>,
    provider: Arc<Provider>,
}

async fn settled(mut done: Completion) -> Result<()> {
    let value = done
        .wait_for(Option::is_some)
        .await
        .map_err(|_| Error::Storage)?;
    (*value).ok_or(Error::Storage)?
}

impl Service {
    pub fn from_env() -> Self {
        Self::new(store::data_dir(), Provider::from_env())
    }
    pub fn new(root: Option<PathBuf>, provider: Provider) -> Self {
        Self {
            root,
            state: Arc::default(),
            provider: Arc::new(provider),
        }
    }
    pub async fn check_model(&self, selected: &str) -> Result<ModelCheck> {
        if !selected.is_empty() && selected != "@codex" && !model::model(selected) {
            return Err(Error::UnsupportedModel);
        }
        Ok(self.provider.check(selected).await)
    }

    pub fn workflow_origin(&self) -> Option<String> {
        self.provider.workflow_origin()
    }

    pub fn provider_status(&self) -> ProviderStatus {
        self.provider.status()
    }

    /// One tool-free provider request. Workflow callers own the deadline,
    /// cancellation and persistence. No chat history is read or appended.
    pub async fn generate_isolated(
        &self,
        model: &str,
        system: &str,
        input: String,
        emit: impl FnMut(&str),
    ) -> Result<()> {
        self.generate_isolated_with_usage(model, system, input, emit)
            .await
            .map(|_| ())
    }

    /// Same tool-free handoff, returning usage only when supplied by the model host.
    pub async fn generate_isolated_with_usage(
        &self,
        model: &str,
        system: &str,
        input: String,
        emit: impl FnMut(&str),
    ) -> Result<Option<Usage>> {
        if !model::model(model) {
            return Err(Error::UnsupportedModel);
        }
        if system.len() > 8192 || input.len() > 256 * 1024 {
            return Err(Error::InvalidInput);
        }
        let messages = vec![
            PromptMessage {
                role: "system",
                content: system.to_owned(),
            },
            PromptMessage {
                role: "user",
                content: input,
            },
        ];
        self.provider
            .generate(
                self.provider.client(model)?,
                model.to_owned(),
                messages,
                emit,
            )
            .await
    }

    // One blocking operation at a time, including read/modify/write. Moving the
    // owned guard into the closure makes admission safe if the HTTP future drops.
    async fn run<T: Send + 'static>(
        &self,
        work: impl FnOnce(&mut State) -> Result<T> + Send + 'static,
    ) -> Result<T> {
        let mut state = self.state.clone().lock_owned().await;
        let root = self.root.clone();
        tokio::task::spawn_blocking(move || {
            if state.db.is_none() {
                state.db = Some(Store::open(root.as_deref().ok_or(Error::Storage)?)?);
            }
            work(&mut state)
        })
        .await
        .map_err(|_| Error::Storage)?
    }

    pub async fn list(&self) -> Result<Vec<Summary>> {
        self.run(|s| s.db()?.list()).await
    }
    pub async fn create(&self, workspace: Option<String>) -> Result<Conversation> {
        let record = Record::new(workspace)?;
        self.run(move |s| {
            s.db()?.write(&record, true)?;
            Ok(record.public())
        })
        .await
    }
    pub async fn get(&self, id: Uuid) -> Result<Conversation> {
        self.run(move |s| Ok(s.record(id)?.public())).await
    }
    pub async fn rename(&self, id: Uuid, title: String) -> Result<Summary> {
        let title = clean(title, 120)?;
        self.run(move |s| {
            let mut r = s.record(id)?;
            r.summary.title = title;
            r.summary.updated_at = Utc::now();
            s.db()?.write(&r, false)?;
            Ok(r.summary)
        })
        .await
    }
    pub async fn remove(&self, id: Uuid) -> Result<()> {
        let done = self
            .run(move |s| {
                // Delete under admission serialization. Checkpoints only UPDATE,
                // never recreate a deleted row, even if this caller disconnects.
                s.db()?.remove(id)?;
                Ok(s.jobs.get(&id).map(Job::cancel))
            })
            .await?;
        if let Some(done) = done {
            settled(done).await?
        }
        Ok(())
    }
    pub async fn stop(&self, id: Uuid, message_id: Option<Uuid>) -> Result<()> {
        let done = self
            .run(move |s| {
                let record = s.record(id)?;
                if let Some(target) = message_id
                    && record.messages.last().map(|m| m.id) != Some(target)
                {
                    return Err(Error::GenerationMismatch);
                }
                Ok(s.jobs.get(&id).map(Job::cancel))
            })
            .await?;
        if let Some(done) = done {
            settled(done).await?
        }
        Ok(())
    }
    pub async fn shutdown(&self) {
        let jobs = {
            let mut state = self.state.lock().await;
            state.closed = true;
            state.jobs.values().map(Job::cancel).collect::<Vec<_>>()
        };
        for job in jobs {
            let _ = settled(job).await;
        }
    }

    pub async fn submit(&self, id: Uuid, mut input: Submission) -> Result<Feed> {
        input.validate()?;
        let service = self.clone();
        self.run(move |s| {
            if s.closed {
                return Err(Error::ShuttingDown);
            }
            let mut record = s.record(id)?;
            if let Some((index, request)) = record
                .requests
                .iter()
                .enumerate()
                .find(|(_, r)| r.key == input.request_id)
            {
                if request.model != input.model
                    || record.messages[2 * index].content != input.content
                {
                    return Err(Error::RequestConflict);
                }
                return s.feed(&record, index);
            }
            if s.jobs.contains_key(&id) {
                return Err(Error::GenerationBusy);
            }
            if s.jobs.len() >= MAX_JOBS {
                return Err(Error::Capacity);
            }
            // An oversized new turn must not reserve an idempotency key,
            // change the title, or dispatch a generation without a user message.
            let messages = prompt(
                &record.messages,
                &input.content,
                service.provider.input_budget(),
            )?;
            let client = service.provider.client(&input.model)?;
            let model = input.model.clone();
            let index = record.requests.len();
            record.admit(input)?;
            let reply = record.messages[2 * index + 1].clone();
            let (cancel, signal) = watch::channel(false);
            let (finish, done) = watch::channel(None);
            let (events, _) = broadcast::channel(64);
            let live = Arc::new(Mutex::new(reply.clone()));
            s.db()?.write(&record, false)?;
            s.jobs.insert(
                id,
                Job {
                    id: reply.id,
                    live: live.clone(),
                    events: events.clone(),
                    cancel,
                    done,
                },
            );
            let generation = Generation {
                service,
                id,
                message_id: reply.id,
                signal,
                live,
                events,
            };
            tokio::spawn(async move {
                let result = generation.run(client, model, messages).await;
                finish.send_replace(Some(result));
            });
            s.feed(&record, index)
        })
        .await
    }
}

struct Generation {
    service: Service,
    id: Uuid,
    message_id: Uuid,
    signal: watch::Receiver<bool>,
    live: Arc<Mutex<Message>>,
    events: broadcast::Sender<Event>,
}

impl Generation {
    async fn run(
        mut self,
        client: reqwest::Client,
        model: String,
        messages: Vec<PromptMessage>,
    ) -> Result<()> {
        let id = self.id;
        let message_id = self.message_id;
        let dirty = Notify::new();
        let result = {
            let generate = self
                .service
                .provider
                .generate(client, model, messages, |chunk| {
                    let mut reply = self.live.lock().unwrap_or_else(|e| e.into_inner());
                    reply.content.push_str(chunk);
                    let _ = self.events.send(Event::Delta {
                        conversation_id: id,
                        message_id,
                        text: chunk.to_owned(),
                    });
                    dirty.notify_one();
                });
            let checkpoint = async {
                loop {
                    dirty.notified().await;
                    let _ = self
                        .service
                        .run(move |s| {
                            let r = s.record(id)?;
                            if r.messages.last().is_some_and(|m| {
                                m.id == message_id && m.status == Status::Streaming
                            }) {
                                s.db()?.write(&r, false)?;
                            }
                            Ok(())
                        })
                        .await;
                    sleep(Duration::from_millis(500)).await;
                }
            };
            tokio::select! {
                biased;
                _ = self.signal.changed() => Ok(()),
                result = timeout(Duration::from_secs(120), generate) => {
                    result.unwrap_or(Err(Error::DeliveryUnknown)).map(|_|())
                }
                _ = checkpoint => unreachable!(),
            }
        };
        // The provider future and its HTTP body are gone before settlement.
        self.service
            .run(move |s| {
                let job = s.jobs.remove(&id).ok_or(Error::GenerationMismatch)?;
                let stopped = *job.cancel.borrow();
                let outcome = (|| {
                    let mut record = s.db()?.read(id)?;
                    let last = record
                        .messages
                        .last_mut()
                        .filter(|m| m.id == message_id && m.status == Status::Streaming)
                        .ok_or(Error::GenerationMismatch)?;
                    let failure = if stopped { None } else { result.err() };
                    *last = job.snapshot();
                    last.status = if stopped {
                        Status::Stopped
                    } else if failure.is_some() {
                        Status::Error
                    } else {
                        Status::Complete
                    };
                    let message = last.clone();
                    record
                        .requests
                        .last_mut()
                        .ok_or(Error::CorruptRecord)?
                        .error = failure;
                    record.summary.updated_at = Utc::now();
                    s.db()?.write(&record, false)?;
                    let _ = job.events.send(Event::Message { message });
                    if let Some(error) = failure {
                        let _ = job.events.send(Event::failure(id, message_id, error));
                    }
                    Ok(())
                })();
                if let Err(e) = outcome {
                    let _ = job.events.send(Event::failure(id, message_id, e));
                    if e == Error::NotFound && stopped {
                        return Ok(());
                    }
                }
                outcome
            })
            .await
    }
}
