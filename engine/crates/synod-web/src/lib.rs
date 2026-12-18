//! Local browser transport for SYNOD.
mod assets;
mod auth;
mod browser;
mod conversations;
mod http;
mod model_preference;
mod project;
mod server;
mod workflows;
mod workspace;

use std::{io, time::Duration};

#[derive(Default)]
pub struct Config {
    pub port: u16,
    pub no_open: bool,
    pub workspace: Option<std::path::PathBuf>,
}

pub fn run(config: Config) -> io::Result<()> {
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?;
    let result = runtime.block_on(async {
        let server = server::Server::configured(
            config.port,
            synod_conversation::Service::from_env(),
            config.workspace.as_deref(),
            model_preference::directory().ok().as_deref(),
        )
        .await?;
        let link = server.launch_link();
        use std::io::Write;
        writeln!(
            io::stdout(),
            "Synod listening on {}/ (Ctrl+C to stop)",
            server.origin()
        )?;
        let launch = tokio::spawn(browser::launch(link, config.no_open));
        let result = server.serve(shutdown()).await;
        launch.abort();
        result
    });
    runtime.shutdown_timeout(Duration::from_secs(1));
    result
}

async fn shutdown() -> io::Result<()> {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{SignalKind, signal};
        let mut term = signal(SignalKind::terminate())?;
        tokio::select! {
            result = tokio::signal::ctrl_c() => result,
            _ = term.recv() => Ok(()),
        }
    }
    #[cfg(windows)]
    {
        let mut interrupt = tokio::signal::windows::ctrl_c()?;
        let mut stop = tokio::signal::windows::ctrl_break()?;
        tokio::select! {
            _ = interrupt.recv() => Ok(()),
            _ = stop.recv() => Ok(()),
        }
    }
}

#[cfg(test)]
mod tests;
