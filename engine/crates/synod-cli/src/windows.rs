use super::{CancellationToken, RunnerError, SIGNAL_PENDING, read_reply};
use std::io;
use std::os::windows::io::AsRawHandle;
use std::sync::atomic::Ordering;
use std::time::Duration;
use windows_sys::Win32::System::Console::{
    CTRL_BREAK_EVENT, CTRL_C_EVENT, GetConsoleCP, SetConsoleCtrlHandler,
};
use windows_sys::Win32::System::IO::CancelSynchronousIo;

extern "system" fn console_event(event: u32) -> i32 {
    if matches!(event, CTRL_C_EVENT | CTRL_BREAK_EVENT) {
        SIGNAL_PENDING.store(true, Ordering::Relaxed);
        return 1;
    }
    0
}

pub(super) fn install_signal_handlers() -> io::Result<()> {
    // SAFETY: GetConsoleCP takes no arguments. GUI launches without a console
    // have no control events and must still be able to run with redirected I/O.
    if unsafe { GetConsoleCP() } == 0 {
        return Ok(());
    }
    // SAFETY: static callback of the required ABI, referencing only a static
    // atomic for the entire lifetime of this single-command executable.
    if unsafe { SetConsoleCtrlHandler(Some(console_event), 1) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

pub(super) fn manual(cancel: &CancellationToken) -> Result<String, RunnerError> {
    let token = cancel.clone();
    let reader = std::thread::Builder::new()
        .spawn(move || read_reply(&token, |line| Ok(io::stdin().read_line(line)?)))?;
    join_input(cancel, reader)
}

fn join_input(
    cancel: &CancellationToken,
    reader: std::thread::JoinHandle<Result<String, RunnerError>>,
) -> Result<String, RunnerError> {
    while !reader.is_finished() {
        if cancel.is_cancelled() {
            // SAFETY: this join handle keeps our dedicated input thread alive
            // as a kernel object. No other thread's pending I/O is targeted.
            // Retry to cover a request arriving just before ReadFile begins.
            unsafe {
                CancelSynchronousIo(reader.as_raw_handle());
            }
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    let result = reader
        .join()
        .map_err(|_| io::Error::other("manual input thread panicked"))?;
    // A console read can itself return on Ctrl+C before the relay wakes.
    if SIGNAL_PENDING.load(Ordering::Relaxed) {
        cancel.cancel();
    }
    cancel.check()?;
    result
}

#[cfg(test)]
#[test]
fn control_callback_reaches_active_token_and_interrupts_a_pipe_read() {
    use std::io::Read;
    let (mut pipe, writer) = io::pipe().unwrap();
    let (entered, ready) = std::sync::mpsc::sync_channel(1);
    let reader = std::thread::spawn(move || {
        entered.send(()).unwrap();
        pipe.read_exact(&mut [0])?;
        Ok(String::new())
    });
    let cancel = CancellationToken::new();
    std::thread::scope(|scope| {
        let _shutdown = super::relay_signals(scope, &cancel);
        let (done, deadline) = std::sync::mpsc::sync_channel(1);
        let fallback = scope.spawn(move || {
            let result = deadline.recv_timeout(Duration::from_secs(5));
            drop(writer);
            result
        });
        ready.recv_timeout(Duration::from_secs(5)).unwrap();
        assert_eq!(console_event(2), 0);
        assert_eq!(console_event(CTRL_C_EVENT), 1);
        assert!(matches!(
            join_input(&cancel, reader),
            Err(RunnerError::Cancelled(_))
        ));
        done.send(()).unwrap();
        fallback.join().unwrap().unwrap();
        assert!(cancel.is_cancelled());
        assert_eq!(console_event(CTRL_BREAK_EVENT), 1);
    });
}
