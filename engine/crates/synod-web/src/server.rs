use crate::{
    auth::Session,
    http::{self, Context},
};
use hyper::{
    server::conn::http1,
    service::{Service, service_fn},
};
use hyper_util::{
    rt::{TokioIo, TokioTimer},
    service::TowerToHyperService,
};
use std::{io, net::Ipv4Addr, sync::Arc, time::Duration};
use tokio::{net::TcpListener, task::JoinSet, time::timeout};

const CONNECTIONS: usize = 64;
const DRAIN: Duration = Duration::from_secs(2);

pub(crate) struct Server {
    #[cfg(not(test))]
    listener: TcpListener,
    #[cfg(test)]
    pub(crate) listener: Arc<TcpListener>,
    context: Arc<Context>,
}

impl Server {
    #[cfg(test)]
    pub(crate) async fn bind(port: u16) -> io::Result<Self> {
        Self::with_chat(port, synod_conversation::Service::from_env()).await
    }

    #[cfg(test)]
    pub(crate) async fn with_chat(
        port: u16,
        chat: synod_conversation::Service,
    ) -> io::Result<Self> {
        Self::configured(port, chat, None, None).await
    }

    pub(crate) async fn configured(
        port: u16,
        chat: synod_conversation::Service,
        root: Option<&std::path::Path>,
        profile: Option<&std::path::Path>,
    ) -> io::Result<Self> {
        let workspace = root
            .map(crate::workspace::Workspace::open)
            .transpose()?
            .map(Arc::new);
        let workflows = workspace
            .as_ref()
            .map(|workspace| {
                crate::workflows::Workflows::open(workspace.clone(), profile, chat.clone())
            })
            .transpose()?;
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, port))
            .await
            .map_err(|err| {
                if err.kind() == io::ErrorKind::AddrInUse {
                    io::Error::new(
                        err.kind(),
                        format!("127.0.0.1:{port} already in use. Try synod ui --port 0."),
                    )
                } else {
                    err
                }
            })?;
        let authority = listener.local_addr()?.to_string();
        let context = Arc::new(Context {
            origin: format!("http://{authority}"),
            authority,
            session: Session::new()?,
            workflows: workflows.map(std::sync::OnceLock::from).unwrap_or_default(),
            profile: profile.map(|p| p.to_owned()),
            probing: Default::default(),
            picking: std::sync::Mutex::new("idle"),
            chat,
            streams: Arc::new(tokio::sync::Semaphore::new(12)),
        });
        #[cfg(test)]
        let listener = Arc::new(listener);
        Ok(Self { listener, context })
    }

    pub(crate) fn origin(&self) -> &str {
        &self.context.origin
    }

    pub(crate) fn launch_link(&self) -> String {
        self.context.session.link(self.origin())
    }

    pub(crate) async fn serve(
        self,
        shutdown: impl Future<Output = io::Result<()>>,
    ) -> io::Result<()> {
        let chat = self.context.chat.clone();
        let context = self.context.clone();
        let service = TowerToHyperService::new(http::router(self.context));
        let mut tasks = JoinSet::new();
        tokio::pin!(shutdown);
        let result = loop {
            tokio::select! {
                biased;
                result = &mut shutdown => break result,
                Some(completed) = tasks.join_next(), if !tasks.is_empty() => {
                    if completed.is_err() {
                        break Err(io::Error::other("web connection task failed"));
                    }
                }
                stream = self.listener.accept(), if tasks.len() < CONNECTIONS => {
                    let socket = match stream {
                        Ok((socket, _)) => socket,
                        Err(err) if matches!(err.kind(), io::ErrorKind::ConnectionAborted
                            | io::ErrorKind::ConnectionReset | io::ErrorKind::Interrupted) => continue,
                        Err(err) => break Err(err),
                    };
                    let service = service.clone();
                    tasks.spawn(async move {
                        // One HTTP/1 request per connection. A slow header, reader or
                        // disconnected client only consumes its own bounded slot.
                        // Extend only after an authenticated submission has produced
                        // a streaming response. Body uploads retain the short deadline.
                        let stream = tokio::sync::Notify::new();
                        let signal = &stream;
                        let handler = service_fn(move |req: hyper::Request<hyper::body::Incoming>| {
                            let extended = matches!(req.uri().path(), "/api/v1/workspace/open" | "/api/v1/workspace/confirm" | "/api/v1/workspace/agents/eligibility" | "/api/v1/workspace/agents/check") && req.method() == hyper::Method::POST;
                            let response = service.call(req);
                            async move {
                                if extended { signal.notify_one(); }
                                let result = response.await?;
                                if result.extensions().get::<crate::conversations::Streaming>().is_some() {
                                    signal.notify_one();
                                }
                                Ok::<_, std::convert::Infallible>(result)
                            }
                        });
                        let conn = http1::Builder::new()
                            .timer(TokioTimer::new())
                            .keep_alive(false)
                            .max_headers(48)
                            .max_buf_size(16 * 1024)
                            .header_read_timeout(Duration::from_secs(5))
                            .serve_connection(TokioIo::new(socket), handler);
                        tokio::pin!(conn);
                        tokio::select! {
                            _ = timeout(Duration::from_secs(15), &mut conn) => {},
                            _ = stream.notified() => {
                                let _ = timeout(Duration::from_secs(135), conn).await;
                            }
                        }
                    });
                }
            }
        };
        drop(self.listener);
        if let Some(service) = context.workflows.get().cloned() {
            let _ = timeout(Duration::from_secs(5), service.shutdown()).await;
        }
        let _ = timeout(Duration::from_secs(5), chat.shutdown()).await;
        if timeout(DRAIN, async { while tasks.join_next().await.is_some() {} })
            .await
            .is_err()
        {
            tasks.shutdown().await;
        }
        result
    }
}
