use axum::http::{HeaderMap, header::AUTHORIZATION};
use std::io;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};
use subtle::ConstantTimeEq;

const BOOTSTRAP_TTL: Duration = Duration::from_secs(120);
const SESSION_TTL: Duration = Duration::from_secs(8 * 60 * 60);

// Deliberately no Debug, Display or Serialize for session state.
pub(crate) struct Session {
    ticket: String,
    bearer: String,
    started: Instant,
    used: AtomicBool,
}

fn random_hex() -> io::Result<String> {
    let mut bytes = [0; 32];
    getrandom::fill(&mut bytes).map_err(|_| io::Error::other("cannot obtain OS randomness"))?;
    Ok(bytes.iter().map(|byte| format!("{byte:02x}")).collect())
}

fn matches(headers: &HeaderMap, scheme: &[u8], secret: &str) -> bool {
    let mut values = headers.get_all(AUTHORIZATION).iter();
    let Some(value) = values.next() else {
        return false;
    };
    values.next().is_none()
        && value
            .as_bytes()
            .strip_prefix(scheme)
            .is_some_and(|v| bool::from(v.ct_eq(secret.as_bytes())))
}

impl Session {
    pub(crate) fn new() -> io::Result<Self> {
        Ok(Self {
            ticket: random_hex()?,
            bearer: random_hex()?,
            started: Instant::now(),
            used: AtomicBool::new(false),
        })
    }

    pub(crate) fn link(&self, origin: &str) -> String {
        format!("{origin}/#bootstrap={}", self.ticket)
    }

    pub(crate) fn exchange(&self, headers: &HeaderMap) -> Option<&str> {
        (self.started.elapsed() < BOOTSTRAP_TTL
            && matches(headers, b"Bootstrap ", &self.ticket)
            && !self.used.swap(true, Ordering::AcqRel))
        .then_some(&self.bearer)
    }

    pub(crate) fn permits(&self, headers: &HeaderMap) -> bool {
        self.used.load(Ordering::Acquire)
            && self.started.elapsed() < SESSION_TTL
            && matches(headers, b"Bearer ", &self.bearer)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn expired_credentials_are_rejected() {
        let mut session = Session::new().unwrap();
        let mut headers = HeaderMap::new();
        headers.insert(
            AUTHORIZATION,
            format!("Bootstrap {}", session.ticket).parse().unwrap(),
        );
        session.started -= BOOTSTRAP_TTL;
        assert!(session.exchange(&headers).is_none());
        session.started = Instant::now();
        assert!(session.exchange(&headers).is_some());
        headers.insert(
            AUTHORIZATION,
            format!("Bearer {}", session.bearer).parse().unwrap(),
        );
        assert!(session.permits(&headers));
        session.started -= SESSION_TTL;
        assert!(!session.permits(&headers));
    }
}
