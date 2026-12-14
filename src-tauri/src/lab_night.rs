//! The lab `campanhas.py` calls the night scheduler makes in coordinator mode
//! (agent-workflow-lab#1087): a fixed list of actions, each built into an argv here and run
//! without a shell in the project's main checkout.
use serde::Serialize;
use std::io::Read;
use std::path::Path;
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use crate::git_control::hide_console;

/// `noite-flag ligar` runs up to 20 s of git before it answers.
const TIMEOUT: Duration = Duration::from_secs(40);

#[derive(Debug, Serialize)]
pub struct LabNightOutput {
    pub code: i32,
    pub stdout: String,
}

/// The script's arguments for `acao`; None for anything outside the list.
fn argv(acao: &str) -> Option<&'static [&'static str]> {
    Some(match acao {
        "noite-flag estado" => &["noite-flag", "estado"],
        "noite-flag ligar" => &["noite-flag", "ligar"],
        "noite-flag desligar" => &["noite-flag", "desligar"],
        "coordenador tomar" => &["coordenador", "tomar"],
        "coordenador estado" => &["coordenador", "estado"],
        "listar --noite" => &["listar", "--noite"],
        "selecionar --dry-run" => &["selecionar", "--dry-run"],
        _ => return None,
    })
}

/// Runs `python <lab>/bin/campanhas.py <acao>` in `cwd`; `coordenador` is the identity the lock
/// calls need and run with, and no other call gets one.
#[tauri::command]
pub async fn lab_night(
    lab: String,
    cwd: String,
    acao: String,
    coordenador: Option<String>,
) -> Result<LabNightOutput, String> {
    tokio::task::spawn_blocking(move || run(&lab, &cwd, &acao, coordenador.as_deref(), TIMEOUT))
        .await
        .map_err(|error| format!("lab_night: blocking task failed: {error}"))?
}

fn run(
    lab: &str,
    cwd: &str,
    acao: &str,
    coordenador: Option<&str>,
    timeout: Duration,
) -> Result<LabNightOutput, String> {
    let args = argv(acao).ok_or_else(|| format!("lab_night: unknown action {acao:?}"))?;
    let mut command = Command::new("python");
    command
        .arg(Path::new(lab).join("bin").join("campanhas.py"))
        .args(args)
        .current_dir(cwd)
        .env_remove("CAMPANHAS_COORDENADOR")
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    if acao.starts_with("coordenador ") {
        let quem = coordenador
            .map(str::trim)
            .filter(|quem| !quem.is_empty())
            .ok_or("lab_night: the coordinator calls need an identity")?;
        command.env("CAMPANHAS_COORDENADOR", quem);
    }
    hide_console(&mut command);
    let mut child = command
        .spawn()
        .map_err(|error| format!("lab_night: {error}"))?;
    let mut pipe = child.stdout.take().ok_or("lab_night: no stdout")?;
    let (sender, receiver) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut buffer = Vec::new();
        let _ = pipe.read_to_end(&mut buffer);
        let _ = sender.send(buffer);
    });
    let deadline = Instant::now() + timeout;
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                let left = deadline.saturating_duration_since(Instant::now());
                let stdout = receiver.recv_timeout(left).unwrap_or_default();
                return Ok(LabNightOutput {
                    code: status.code().unwrap_or(-1),
                    stdout: String::from_utf8_lossy(&stdout).into_owned(),
                });
            }
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(50)),
            Ok(None) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("lab_night: {acao} timed out"));
            }
            Err(error) => return Err(format!("lab_night: {error}")),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lab_night_refuses_an_action_outside_the_list() {
        for acao in [
            "coordenador soltar",
            "noite-flag agendar",
            "tomar",
            "noite-flag ligar; rm -rf /",
            "",
        ] {
            let error = run(".", ".", acao, Some("alethe:x"), TIMEOUT).unwrap_err();
            assert!(error.contains("unknown action"), "{acao}: {error}");
        }
    }

    #[test]
    fn lab_night_coordinator_calls_need_an_identity() {
        for quem in [None, Some(""), Some("  ")] {
            let error = run(".", ".", "coordenador tomar", quem, TIMEOUT).unwrap_err();
            assert!(error.contains("identity"), "{quem:?}: {error}");
        }
    }

    #[test]
    fn lab_night_builds_every_listed_action() {
        for acao in [
            "noite-flag estado",
            "noite-flag ligar",
            "noite-flag desligar",
            "coordenador tomar",
            "coordenador estado",
            "listar --noite",
            "selecionar --dry-run",
        ] {
            assert_eq!(argv(acao).map(|args| args.join(" ")).as_deref(), Some(acao));
        }
    }
}
