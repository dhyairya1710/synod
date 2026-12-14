use std::io;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};

/// A cooperative, one-way stop request. Each new token is independent.
/// Passing clones to multiple executions intentionally cancels them together.
#[derive(Clone, Debug, Default)]
pub struct CancellationToken(Arc<AtomicBool>);

#[derive(Debug, Clone, Copy, thiserror::Error)]
#[error("execution cancelled")]
pub struct Cancelled;

impl CancellationToken {
    pub fn new() -> Self {
        Self::default()
    }

    /// Request a stop. Wait for execution to return before assuming cleanup is complete.
    pub fn cancel(&self) {
        // The bit conveys no payload. Joins and the store commit establish completion.
        self.0.store(true, Ordering::Relaxed);
    }

    pub fn is_cancelled(&self) -> bool {
        self.0.load(Ordering::Relaxed)
    }

    pub fn check(&self) -> Result<(), Cancelled> {
        if self.is_cancelled() {
            Err(Cancelled)
        } else {
            Ok(())
        }
    }
}

// Keep the marker across process and clipboard helpers. Unrelated EINTR is not cancellation.
impl From<Cancelled> for io::Error {
    fn from(error: Cancelled) -> Self {
        Self::new(io::ErrorKind::Interrupted, error)
    }
}

impl Cancelled {
    pub(crate) fn is_io(error: &io::Error) -> bool {
        error.get_ref().is_some_and(|inner| inner.is::<Self>())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cancellation_is_shared_per_token_and_permanent_across_threads() {
        fn assert_send_sync<T: Send + Sync>() {}
        assert_send_sync::<CancellationToken>();
        let a = CancellationToken::new();
        let b = CancellationToken::default();
        let handle = a.clone();
        drop(b.clone());
        assert!(!a.is_cancelled());
        assert!(a.check().is_ok());
        std::thread::spawn(move || {
            handle.cancel();
            handle.cancel();
            assert!(handle.is_cancelled());
        })
        .join()
        .unwrap();
        assert!(matches!(a.check(), Err(Cancelled)));
        assert!(b.check().is_ok());
        b.cancel();
        assert!(a.is_cancelled() && b.is_cancelled());
        assert!(!CancellationToken::new().is_cancelled());
    }

    #[test]
    fn interrupted_io_alone_does_not_indicate_cancellation() {
        assert!(matches!(
            crate::RunnerError::from(io::Error::from(io::ErrorKind::Interrupted)),
            crate::RunnerError::Io(_)
        ));
        assert!(matches!(
            crate::RunnerError::from(io::Error::from(Cancelled)),
            crate::RunnerError::Cancelled(_)
        ));
    }
}
