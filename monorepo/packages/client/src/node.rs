//! The verbs that run on Node: `init`, `identity`, `skill`, `service`, `serve` and `migrate`, and everything else this client does not do (`--help` of a verb, the top-level help, a verb it does not know).
//! The client runs `node <the directory of this binary>/aperas.js <args>` with the environment, standard input, output and error it was given, and exits with the status Node ended with.

use std::io::ErrorKind;
use std::os::unix::process::ExitStatusExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

pub const NODE_MISSING: &str = "[aperas] This command runs on Node.js, which was not found on the PATH. Install Node.js to use it.";

/// The bundle of the Node CLI, which sits beside this binary.
pub fn bundle() -> PathBuf {
    std::env::current_exe().ok().and_then(|exe| exe.parent().map(|d| d.join("aperas.js"))).unwrap_or_else(|| PathBuf::from("aperas.js"))
}

/// Runs `program script args...` and gives the exit status: Node's own, or 128 plus the signal that ended it. `Err` is the message to print when the program or the script is missing.
pub fn run_child(program: &str, script: &Path, args: &[String]) -> Result<i32, String> {
    if !script.exists() {
        return Err(format!("[aperas] The Node CLI {} was not found; it belongs beside this program.", script.display()));
    }
    match Command::new(program).arg(script).args(args).status() {
        Ok(status) => Ok(status.code().unwrap_or_else(|| 128 + status.signal().unwrap_or(0))),
        Err(e) if e.kind() == ErrorKind::NotFound => Err(NODE_MISSING.to_string()),
        Err(e) => Err(format!("[aperas] Node could not be run: {e}")),
    }
}

/// Runs `program script args...` with its standard output taken and its standard error passed on, and gives that output. `Err` is the message to print: the one of `run_child` for a missing program or script, or the exit status of a child that did not end well.
pub fn run_capture(program: &str, script: &Path, args: &[String]) -> Result<String, String> {
    if !script.exists() {
        return Err(format!("[aperas] The Node CLI {} was not found; it belongs beside this program.", script.display()));
    }
    match Command::new(program).arg(script).args(args).stdin(Stdio::null()).stderr(Stdio::inherit()).output() {
        Ok(out) if out.status.success() => String::from_utf8(out.stdout).map_err(|_| "[aperas] Node printed text that is not UTF-8.".to_string()),
        Ok(out) => Err(format!("[aperas] Node ended with status {} when asked for the identity of this client.", out.status.code().unwrap_or_else(|| 128 + out.status.signal().unwrap_or(0)))),
        Err(e) if e.kind() == ErrorKind::NotFound => Err(NODE_MISSING.to_string()),
        Err(e) => Err(format!("[aperas] Node could not be run: {e}")),
    }
}

/// Hands the whole command line to Node and ends with its status.
pub fn hand_over(args: &[String]) -> ! {
    match run_child("node", &bundle(), args) {
        Ok(code) => std::process::exit(code),
        Err(message) => {
            eprintln!("{message}");
            std::process::exit(1);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn script(name: &str, body: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("aperas-client-node-{name}-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let file = dir.join("aperas.js");
        fs::write(&file, body).unwrap();
        file
    }

    #[test]
    fn the_status_of_the_child_is_passed_on() {
        let file = script("status", "exit 7");
        assert_eq!(run_child("sh", &file, &[]), Ok(7));
        assert_eq!(run_child("sh", &script("ok", "exit 0"), &[]), Ok(0));
    }

    #[test]
    fn the_arguments_reach_the_child_after_the_script() {
        let out = std::env::temp_dir().join(format!("aperas-client-node-args-out-{}", std::process::id()));
        let file = script("args", &format!("printf '%s|' \"$@\" > {}", out.display()));
        assert_eq!(run_child("sh", &file, &["service".into(), "--x y".into()]), Ok(0));
        assert_eq!(fs::read_to_string(&out).unwrap(), "service|--x y|");
        let _ = fs::remove_file(&out);
    }

    #[test]
    fn a_child_ended_by_a_signal_is_128_plus_the_signal() {
        let file = script("signal", "kill -TERM $$");
        assert_eq!(run_child("sh", &file, &[]), Ok(128 + 15));
    }

    #[test]
    fn the_output_of_the_child_is_taken_and_a_failure_is_named() {
        let ok = script("capture", "printf '{\"a\":1}\\n'");
        assert_eq!(run_capture("sh", &ok, &[]), Ok("{\"a\":1}\n".to_string()));
        let bad = script("capture-bad", "exit 4");
        assert!(run_capture("sh", &bad, &[]).unwrap_err().contains("status 4"));
        assert_eq!(run_capture("aperas-no-such-node-program", &ok, &[]), Err(NODE_MISSING.to_string()));
    }

    #[test]
    fn a_missing_node_is_one_fixed_message() {
        let file = script("missing", "exit 0");
        assert_eq!(run_child("aperas-no-such-node-program", &file, &[]), Err(NODE_MISSING.to_string()));
    }

    #[test]
    fn a_missing_bundle_is_named() {
        let err = run_child("sh", Path::new("/nonexistent/aperas.js"), &[]).unwrap_err();
        assert!(err.contains("/nonexistent/aperas.js"));
    }
}
