//! A single non-secret preference shared across ephemeral loopback ports.
use serde::{Deserialize, Serialize};
use std::{
    env, fs,
    io::{self, Read, Write},
    path::{Path, PathBuf},
};
use synod_conversation::{Error, Result};

pub(crate) const PATH: &str = "/api/v1/preferences/chat-model";

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Preference {
    model: String,
}

fn valid(model: &str) -> bool {
    model.is_empty()
        || (model.len() <= 120
            && (model.as_bytes()[0].is_ascii_alphanumeric() || model.starts_with('_'))
            && model
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"_./:@-".contains(&b))
            && !matches!(
                model,
                "local"
                    | "manual"
                    | "clipboard"
                    | "manual_handoff"
                    | "browser_handoff"
                    | "codex_cli"
                    | "claude_cli"
            ))
}

pub(crate) fn access(update: Option<Preference>) -> Result<Preference> {
    #[cfg(windows)]
    let base = env::var_os("LOCALAPPDATA").map(PathBuf::from);
    #[cfg(target_os = "macos")]
    let base = env::home_dir().map(|p| p.join("Library/Application Support"));
    #[cfg(all(unix, not(target_os = "macos")))]
    let base = env::var_os("XDG_DATA_HOME")
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .or_else(|| env::home_dir().map(|p| p.join(".local/share")));

    let dir = base.ok_or(Error::Storage)?.join("synod").join("web-v1");
    if !dir.is_absolute()
        || dir.starts_with(env::current_dir().map_err(|_| Error::Storage)?)
        || dir
            .components()
            .any(|part| part == std::path::Component::ParentDir)
    {
        return Err(Error::Storage);
    }
    store(&dir, update)
}

fn store(dir: &Path, update: Option<Preference>) -> Result<Preference> {
    let path = dir.join("chat-model");
    if let Some(pref) = update {
        if !valid(&pref.model) {
            return Err(Error::UnsupportedModel);
        }
        fs::create_dir_all(dir).map_err(|_| Error::Storage)?;
        let mut temp = tempfile::NamedTempFile::new_in(dir).map_err(|_| Error::Storage)?;
        temp.write_all(pref.model.as_bytes())
            .map_err(|_| Error::Storage)?;
        temp.as_file().sync_all().map_err(|_| Error::Storage)?;
        temp.persist(path).map_err(|_| Error::Storage)?;
        return Ok(pref);
    }
    let mut model = String::new();
    match fs::File::open(path) {
        Ok(file) => {
            file.take(121)
                .read_to_string(&mut model)
                .map_err(|_| Error::Storage)?;
            if !valid(&model) {
                return Err(Error::CorruptRecord);
            }
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => {}
        Err(_) => return Err(Error::Storage),
    }
    Ok(Preference { model })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_bounded_named_model_is_persisted() {
        let dir = tempfile::tempdir().unwrap();
        let get = || store(dir.path(), None).map(|p| p.model);
        let set = |value: &str| {
            store(
                dir.path(),
                Some(Preference {
                    model: value.into(),
                }),
            )
        };
        assert_eq!(get().unwrap(), "");
        set("org/model:latest").unwrap();
        for bad in ["@route", "manual", "a b", &"x".repeat(121)] {
            assert!(matches!(set(bad), Err(Error::UnsupportedModel)));
        }
        assert_eq!(get().unwrap(), "org/model:latest");
        fs::write(dir.path().join("chat-model"), "x".repeat(121)).unwrap();
        assert_eq!(get(), Err(Error::CorruptRecord));
        set("").unwrap();
        assert_eq!(get().unwrap(), "");
    }
}
