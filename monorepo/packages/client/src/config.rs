//! The project the caller is in: the walk-up from the caller's directory to the nearest `aperas.config.json`, its `projectId` and the run directory where the service's socket and lock are.
//! Nothing else of the config is read here: the service holds the graphs and checks the rest.

use serde_json::Value;
use std::env;
use std::fs;
use std::path::{Component, Path, PathBuf};

const CONFIG_FILENAME: &str = "aperas.config.json";

pub struct Project {
    pub project_id: String,
    pub run_dir: PathBuf,
}

const INIT_ADVICE: &str = "To make a graph, create or enter a directory for it and run 'aperas init' there (it writes aperas.config.json, an empty Apeiron/ store and an artifacts/ tree); then run the command from that directory or any directory below it.";

/// `path.resolve`: `p` made absolute against `base` and normalised without touching the file system.
fn resolve(base: &Path, p: &str) -> PathBuf {
    let joined = if Path::new(p).is_absolute() { PathBuf::from(p) } else { base.join(p) };
    let mut out = PathBuf::new();
    for c in joined.components() {
        match c {
            Component::ParentDir => {
                out.pop();
            }
            Component::CurDir => {}
            other => out.push(other.as_os_str()),
        }
    }
    out
}

fn text(p: &Path) -> String {
    p.to_string_lossy().into_owned()
}

/// Where the search for the config begins: `APERAS_CWD` when set, else the working directory.
pub fn caller_directory() -> (PathBuf, &'static str) {
    let cwd = env::current_dir().unwrap_or_else(|_| PathBuf::from("/"));
    match env::var("APERAS_CWD") {
        Ok(v) if !v.is_empty() => (resolve(&cwd, &v), "APERAS_CWD"),
        _ => (cwd, "the working directory"),
    }
}

fn find_config(start: &Path) -> Option<PathBuf> {
    let mut dir = start.to_path_buf();
    loop {
        let candidate = dir.join(CONFIG_FILENAME);
        if candidate.exists() {
            return Some(candidate);
        }
        if !dir.pop() {
            return None;
        }
    }
}

extern "C" {
    fn getuid() -> u32;
}

fn default_run_dir(project_id: &str) -> PathBuf {
    let base = match env::var("XDG_RUNTIME_DIR") {
        Ok(v) if !v.trim().is_empty() => PathBuf::from(v),
        _ => {
            let t = ["TMPDIR", "TMP", "TEMP"].iter().find_map(|k| env::var(k).ok().filter(|v| !v.is_empty())).unwrap_or_else(|| "/tmp".to_string());
            PathBuf::from(if t.len() > 1 { t.trim_end_matches('/').to_string() } else { t })
        }
    };
    let cwd = env::current_dir().unwrap_or_else(|_| PathBuf::from("/"));
    // SAFETY: getuid has no arguments and cannot fail.
    resolve(&cwd, &format!("{}/{}-aperas-{}", text(&base), project_id, unsafe { getuid() }))
}

/// The project of the caller. The `Err` is the text of the refusal, which the caller prints after `[aperas] Failed: `.
pub fn find_project() -> Result<Project, String> {
    let (dir, via) = caller_directory();
    let Some(config_path) = find_config(&dir) else {
        let env_state = match env::var("APERAS_CWD") {
            Ok(v) if !v.is_empty() => format!("APERAS_CWD is set to {v}"),
            _ => "APERAS_CWD is not set".to_string(),
        };
        return Err(format!(
            "There is no graph: no {CONFIG_FILENAME} was found in {} (where the search began: {via}) or in any directory above it; {env_state}. Nothing was created.\n{INIT_ADVICE}",
            text(&dir)
        ));
    };
    let cp = text(&config_path);
    let raw: Value = serde_json::from_str(&fs::read_to_string(&config_path).map_err(|e| format!("{cp} isn't valid JSON: {e}"))?).map_err(|e| format!("{cp} isn't valid JSON: {e}"))?;
    let Some(project_id) = raw.get("projectId").and_then(Value::as_str).filter(|s| !s.is_empty()) else {
        return Err(format!("{cp}: \"projectId\" is required: it is the identity of the project, in the syntax of a domain name such as \"aperas.prj\""));
    };
    let project_dir = config_path.parent().unwrap_or(Path::new("/"));
    let run_dir = match env::var("APERAS_RUNTIME_DIR") {
        Ok(v) if !v.trim().is_empty() => resolve(&env::current_dir().unwrap_or_else(|_| PathBuf::from("/")), &v),
        _ => match raw.get("runtimeDir") {
            Some(Value::String(s)) => resolve(project_dir, s),
            _ => default_run_dir(project_id),
        },
    };
    Ok(Project { project_id: project_id.to_string(), run_dir })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolve_normalises() {
        assert_eq!(resolve(Path::new("/a/b"), "../c/./d"), PathBuf::from("/a/c/d"));
        assert_eq!(resolve(Path::new("/a/b"), "/x/../y"), PathBuf::from("/y"));
    }

    #[test]
    fn the_config_is_found_from_a_directory_below_it() {
        let root = env::temp_dir().join(format!("aperas-client-config-{}", std::process::id()));
        let below = root.join("a/b");
        fs::create_dir_all(&below).unwrap();
        assert!(find_config(&below).is_none_or(|p| !p.starts_with(&root)));
        fs::write(root.join(CONFIG_FILENAME), "{}").unwrap();
        assert_eq!(find_config(&below), Some(root.join(CONFIG_FILENAME)));
        fs::remove_dir_all(&root).unwrap();
    }
}
