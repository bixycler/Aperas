//! The client of the Aperas service. Every verb that acts on the project reads its arguments, calls `POST /v1/projects/<id>/<op>` with `render: true` on the unix socket of the service, prints the `lines` to standard output and the `errLines` to standard error,
//! and exits with the `exit` the service gave. The verbs that need Node (`init`, `identity`, `skill`, `service`, `serve`, `migrate`), the `--help` of a verb, the top-level help and every verb this client does not know run the Node CLI as a child process (`node.rs`).
//! What a prompt asks, and the file `project` writes, are the parts only the caller can do (`files.rs`).

mod config;
mod files;
mod http;
mod node;
mod service;

use serde_json::{json, Map, Value};
use service::Answer;
use std::io::Write;

/// The version of the CLI: the crate's, which a test keeps equal to the package's and to the Node CLI's.
const VERSION: &str = env!("CARGO_PKG_VERSION");

/// The verbs this client runs itself.
const VERBS: [&str; 20] = [
    "tree", "show", "unfold", "resolve", "path", "insert", "update", "remove", "revive", "retype", "backlinks", "fold", "zoom", "flush", "reload", "check-links", "profile", "project", "track", "ingest",
];

/// How a verb ends other than well: a message printed after `[aperas] Failed: `, or usage lines printed as they are; both with status 1.
enum Fail {
    Message(String),
    Usage(Vec<String>),
}

type Res = Result<i32, Fail>;

fn failed<T>(message: impl Into<String>) -> Result<T, Fail> {
    Err(Fail::Message(message.into()))
}

fn usage<T>(lines: &[&str]) -> Result<T, Fail> {
    Err(Fail::Usage(lines.iter().map(|l| l.to_string()).collect()))
}

/// The arguments of a verb, taken apart one flag or option at a time.
struct Args(Vec<String>);

impl Args {
    /// Whether `name` is among the arguments; every copy of it is taken out.
    fn flag(&mut self, name: &str) -> bool {
        let before = self.0.len();
        self.0.retain(|a| a != name);
        self.0.len() != before
    }

    /// The word after the first `name`; both are taken out. `None` when there is no `name` or nothing after it.
    fn option(&mut self, name: &str) -> Option<String> {
        let i = self.0.iter().position(|a| a == name)?;
        let value = self.0.get(i + 1).cloned();
        self.0.drain(i..(i + 2).min(self.0.len()));
        value
    }

    /// `--graph <id>` or `--graph=<id>`, taken out: a flag with no value is a refusal, and so is a second one.
    fn graph(&mut self) -> Result<Option<String>, Fail> {
        let mut graph = None;
        let mut rest = Vec::new();
        let mut i = 0;
        while i < self.0.len() {
            let arg = &self.0[i];
            let value = if arg == "--graph" {
                i += 1;
                match self.0.get(i) {
                    Some(v) if !v.is_empty() && !v.starts_with("--") => v.clone(),
                    _ => return failed("'--graph' needs the id of a graph of the project: --graph <id>."),
                }
            } else if let Some(v) = arg.strip_prefix("--graph=") {
                if v.is_empty() {
                    return failed("'--graph' needs the id of a graph of the project: --graph <id>.");
                }
                v.to_string()
            } else {
                rest.push(arg.clone());
                i += 1;
                continue;
            };
            if graph.is_some() {
                return failed("'--graph' is given twice; a call acts on one graph.");
            }
            graph = Some(value);
            i += 1;
        }
        self.0 = rest;
        Ok(graph)
    }

    /// The first word left, when it is not empty.
    fn first(&self) -> Option<&str> {
        self.0.first().map(String::as_str).filter(|s| !s.is_empty())
    }
}

/// The body of a call, built field by field; a field with no value is left out.
#[derive(Default)]
struct Body(Map<String, Value>);

impl Body {
    fn set(&mut self, key: &str, value: impl Into<Value>) -> &mut Self {
        self.0.insert(key.into(), value.into());
        self
    }
    fn opt(&mut self, key: &str, value: Option<String>) -> &mut Self {
        if let Some(v) = value {
            self.0.insert(key.into(), Value::String(v));
        }
        self
    }
    /// A field that only a true value sends.
    fn when(&mut self, key: &str, on: bool) -> &mut Self {
        if on {
            self.0.insert(key.into(), Value::Bool(true));
        }
        self
    }
}

/// The project of the caller and a service of it that answers and accepts this client: what every verb does after its arguments are read.
fn start() -> Result<config::Project, Fail> {
    let project = config::find_project().map_err(Fail::Message)?;
    service::ensure_running(&project).map_err(Fail::Message)?;
    Ok(project)
}

/// Prints what an answer holds: its `errLines` to standard error and its `lines` to standard output.
fn print_answer(a: &Answer) {
    print_lines(&a.err_lines, &a.lines);
}

fn print_lines(err: &[String], out: &[String]) {
    let join = |lines: &[String]| lines.iter().map(|l| format!("{l}\n")).collect::<String>();
    let _ = std::io::stderr().lock().write_all(join(err).as_bytes());
    let mut stdout = std::io::stdout().lock();
    let _ = stdout.write_all(join(out).as_bytes());
    let _ = stdout.flush();
}

/// One call, printed: the status the service gave.
fn run(project: &config::Project, route: &str, body: Body) -> Res {
    let answer = service::call(project, route, body.0).map_err(Fail::Message)?;
    print_answer(&answer);
    Ok(answer.exit)
}

/// `--flush` and `--reload` of a write.
fn flush_reload(args: &mut Args, body: &mut Body) {
    let (flush, reload) = (args.flag("--flush"), args.flag("--reload"));
    body.when("flush", flush).when("reload", reload);
}

// -- The verbs on content --------------------------------------------------------------------------------------------------------------------------

fn path(mut args: Args) -> Res {
    let graph = args.graph()?;
    let reload = args.flag("--reload");
    let Some(id) = args.first().map(str::to_string) else { return usage(&["Usage: aperas path <ref> [--reload]"]) };
    let project = start()?;
    let mut body = Body::default();
    body.set("idArg", id).opt("graph", graph).when("reload", reload);
    run(&project, "path", body)
}

fn show(mut args: Args) -> Res {
    let graph = args.graph()?;
    let (text, reload) = (args.flag("--text"), args.flag("--reload"));
    let Some(path) = args.first().map(str::to_string) else { return usage(&["Usage: aperas show <ref> [--text] [--reload]"]) };
    let project = start()?;
    let mut body = Body::default();
    body.set("pathArg", path).opt("graph", graph).when("text", text).when("reload", reload);
    run(&project, "show", body)
}

fn tree(mut args: Args) -> Res {
    let graph = args.graph()?;
    let (no_holders, tombstoned, reload) = (args.flag("--no-holders"), args.flag("--tombstoned"), args.flag("--reload"));
    let has_view = args.0.iter().any(|a| a == "--view");
    let view = args.option("--view");
    let format = args.option("--format");
    let detail = args.option("--detail");
    let depth = args.option("--depth").and_then(|d| d.trim().parse::<f64>().ok()).filter(|d| d.is_finite());
    // No path and no `--view` at all means the root; a view with no path means the view's own root.
    let path = args.first().map(str::to_string).or_else(|| (!has_view).then(|| ".".to_string()));
    let project = start()?;
    let mut body = Body::default();
    body.opt("pathArg", path).opt("graph", graph).opt("view", view).opt("format", format).opt("detail", detail).when("noHolders", no_holders).when("showTombstoned", tombstoned).when("reload", reload);
    if let Some(d) = depth {
        body.set("maxDepth", d);
    }
    run(&project, "tree", body)
}

fn unfold(mut args: Args) -> Res {
    let graph = args.graph()?;
    let (tombstoned, flush, reload) = (args.flag("--tombstoned"), args.flag("--flush"), args.flag("--reload"));
    // Only the flag's absence is a peek, which changes nothing and so flushes nothing.
    let peek = !args.0.iter().any(|a| a == "--view");
    let view = args.option("--view");
    let Some(r) = args.first().map(str::to_string) else { return usage(&["Usage: aperas unfold <ref> [--view <viewRef>] [--tombstoned] [--flush] [--reload]"]) };
    let project = start()?;
    let mut body = Body::default();
    body.set("ref", r).opt("graph", graph).opt("view", view).set("peek", peek).when("showTombstoned", tombstoned).when("flush", flush && !peek).when("reload", reload);
    run(&project, "unfold", body)
}

/// `fold` and `zoom`: a ref and the view.
fn view_verb(verb: &str, mut args: Args) -> Res {
    let graph = args.graph()?;
    let mut body = Body::default();
    flush_reload(&mut args, &mut body);
    let view = args.option("--view");
    let Some(r) = args.first().map(str::to_string) else {
        return Err(Fail::Usage(vec![format!("Usage: aperas {verb} <ref> [--view <viewRef>] [--flush] [--reload]")]));
    };
    let project = start()?;
    body.set("ref", r).opt("graph", graph).opt("view", view);
    run(&project, verb, body)
}

fn resolve(mut args: Args) -> Res {
    let graph = args.graph()?;
    let mut body = Body::default();
    flush_reload(&mut args, &mut body);
    let base = args.option("--base");
    let create_holder = args.flag("--create-holder");
    // `--titles` takes every word after it.
    let titles = args.0.iter().position(|a| a == "--titles").map(|i| args.0.split_off(i)[1..].to_vec());
    if args.0.is_empty() {
        return usage(&[
            "Usage: aperas resolve [--base <path>] <path> [<path>...]",
            "       aperas resolve [--base <path>] --create-holder <path> --titles <title> [<title>...]",
        ]);
    }
    if create_holder && args.0.len() != 1 {
        return usage(&["[aperas resolve] --create-holder takes exactly one <path> (Aperas-deep-path-resolution-design.md §1)."]);
    }
    let project = start()?;
    body.set("paths", args.0.clone()).opt("graph", graph).opt("base", base).when("createHolder", create_holder);
    if let Some(t) = titles {
        body.set("titles", t);
    }
    run(&project, "resolve", body)
}

fn insert(mut args: Args) -> Res {
    let graph = args.graph()?;
    let mut body = Body::default();
    flush_reload(&mut args, &mut body);
    let (base, after, before) = (args.option("--base"), args.option("--after"), args.option("--before"));
    let Some(path) = args.first().map(str::to_string) else { return usage(&["Usage: aperas insert [--base <path>] <path> [--after <anchor>|--before <anchor>]"]) };
    let markdown = files::read_stdin_if_piped();
    let project = start()?;
    body.set("path", path).opt("graph", graph).opt("base", base).opt("markdown", markdown).opt("after", after).opt("before", before);
    run(&project, "insert", body)
}

fn update(mut args: Args) -> Res {
    let graph = args.graph()?;
    let mut body = Body::default();
    flush_reload(&mut args, &mut body);
    let text_only = args.flag("--text-only");
    let base = args.option("--base");
    let Some(path) = args.first().map(str::to_string) else { return usage(&["Usage: cat content.md | aperas update [--base <path>] <path> [--text-only]"]) };
    let markdown = files::read_stdin();
    if markdown.is_empty() {
        return failed("No markdown was piped to stdin \u{2014} did you forget to pipe content? (e.g. `cat file.md | aperas update ...`)");
    }
    let project = start()?;
    body.set("path", path).opt("graph", graph).opt("base", base).set("markdown", markdown).when("textOnly", text_only);
    run(&project, "update", body)
}

fn remove(mut args: Args) -> Res {
    let graph = args.graph()?;
    let mut body = Body::default();
    flush_reload(&mut args, &mut body);
    let base = args.option("--base");
    let Some(path) = args.first().map(str::to_string) else { return usage(&["Usage: aperas remove [--base <path>] <path>"]) };
    let project = start()?;
    body.set("path", path).opt("graph", graph).opt("base", base);
    run(&project, "remove", body)
}

fn revive(mut args: Args) -> Res {
    let graph = args.graph()?;
    let mut body = Body::default();
    flush_reload(&mut args, &mut body);
    let after_given = args.0.iter().any(|a| a == "--after");
    let (base, after) = (args.option("--base"), args.option("--after"));
    let path = args.first().map(str::to_string);
    let (Some(path), false) = (path, after_given && after.is_none()) else { return usage(&["Usage: aperas revive [--base <path>] [--after <sibling>] <id>"]) };
    let project = start()?;
    body.set("path", path).opt("graph", graph).opt("base", base).opt("after", after);
    run(&project, "revive", body)
}

fn retype(mut args: Args) -> Res {
    let graph = args.graph()?;
    let mut body = Body::default();
    flush_reload(&mut args, &mut body);
    let (base, to) = (args.option("--base"), args.option("--to").filter(|t| !t.is_empty()));
    let (Some(path), Some(to)) = (args.first().map(str::to_string), to) else { return usage(&["Usage: aperas retype [--base <path>] <path> --to <type>"]) };
    let project = start()?;
    body.set("path", path).opt("graph", graph).opt("base", base).set("to", to);
    run(&project, "retype", body)
}

fn backlinks(mut args: Args) -> Res {
    let graph = args.graph()?;
    let (text, reload) = (args.flag("--text"), args.flag("--reload"));
    let Some(path) = args.first().map(str::to_string) else { return usage(&["Usage: aperas backlinks <path> [--text] [--reload]"]) };
    let project = start()?;
    let mut body = Body::default();
    body.set("pathArg", path).opt("graph", graph).when("includeText", text).when("reload", reload);
    run(&project, "backlinks", body)
}

// -- The verbs on the project ----------------------------------------------------------------------------------------------------------------------

fn flush(mut args: Args) -> Res {
    let graph = args.graph()?;
    let clobber = args.flag("--clobber");
    let project = start()?;
    let mut body = Body::default();
    body.opt("graph", graph).when("clobber", clobber);
    run(&project, "flush", body)
}

fn reload(mut args: Args) -> Res {
    let (discard, start_anyway) = (args.flag("--discard"), args.flag("--start-anyway"));
    let project = start()?;
    let mut body = Body::default();
    body.when("discard", discard).when("startAnyway", start_anyway);
    run(&project, "reload", body)
}

fn check_links(mut args: Args) -> Res {
    let repair = args.flag("--repair") | args.flag("--fix");
    let (verbose, json, reload, full) = (args.flag("--verbose"), args.flag("--json"), args.flag("--reload"), args.flag("--full"));
    let project = start()?;
    let mut body = Body::default();
    // A repair writes, and so it flushes.
    body.set("repair", repair).when("flush", repair).when("full", full).when("json", json).when("verbose", verbose).when("reload", reload);
    run(&project, "checkLinks", body)
}

fn profile(mut args: Args) -> Res {
    let subcommand = if args.0.is_empty() { None } else { Some(args.0.remove(0)) };
    let (flush, reload) = (args.flag("--flush"), args.flag("--reload"));
    let (name, kind, profile) = (args.option("--name"), args.option("--kind"), args.option("--profile"));
    let first = args.first().map(str::to_string);
    let mut body = Body::default();
    let route = match subcommand.as_deref() {
        Some("create") => {
            let Some(handle) = first else { return usage(&["Usage: aperas profile create <handle> [--name <name>] [--kind <kind>] [--flush] [--reload]"]) };
            body.set("handle", handle).opt("name", name).opt("kind", kind).when("flush", flush);
            "profiles/create"
        }
        Some("list") => {
            // an empty handle is a handle, as Node reads it ("Profile '' not found"), where the other subcommands take it for none
            body.opt("handle", args.0.first().cloned());
            "profiles/list"
        }
        Some("remove") => {
            let Some(handle) = first else { return usage(&["Usage: aperas profile remove <handle> [--flush] [--reload]"]) };
            body.set("handle", handle).when("flush", flush);
            "profiles/remove"
        }
        Some("create-view") => {
            let (Some(view), Some(owner)) = (first, profile.filter(|p| !p.is_empty())) else { return usage(&["Usage: aperas profile create-view <name> --profile <handle> [--flush] [--reload]"]) };
            body.set("name", view).set("profileHandle", owner).when("flush", flush);
            "views/create"
        }
        Some("list-view") => {
            body.opt("name", args.0.first().cloned());
            "views/list"
        }
        Some("remove-view") => {
            let Some(view) = first else { return usage(&["Usage: aperas profile remove-view <name> [--flush] [--reload]"]) };
            body.set("name", view).when("flush", flush);
            "views/remove"
        }
        _ => return usage(&["Usage: aperas profile {create|list|remove|create-view|list-view|remove-view} ...  (--help for details)"]),
    };
    let project = start()?;
    body.when("reload", reload);
    run(&project, route, body)
}

// -- The verbs on files, which ask ----------------------------------------------------------------------------------------------------------------

/// What a call that may end in a question needs: the question, whether it is asked at all, and what the call that follows a yes changes in the body.
struct Question<'a> {
    text: &'a str,
    ask: bool,
    on_yes: &'a [(&'a str, Value)],
}

/// A call whose answer may end in a question (`afterNo` is present). The answer is printed, and then the question is asked unless it is not to be (`--no-prompt`); on yes the call is made again with `on_yes` set in the body and its answer is printed,
/// and on no the lines of `afterNo` are printed. `Ok` gives the answer that settled it, and whether the person said no.
fn asked(project: &config::Project, route: &str, body: Body, question: &Question, say_yes: &dyn Fn(&str) -> bool) -> Result<(Answer, bool), Fail> {
    let first = service::call(project, route, body.0.clone()).map_err(Fail::Message)?;
    print_answer(&first);
    let Some(after_no) = first.after_no.clone() else { return Ok((first, false)) };
    if question.ask && say_yes(question.text) {
        let mut again = body.0;
        for (key, value) in question.on_yes {
            again.insert((*key).into(), value.clone());
        }
        let second = service::call(project, route, again).map_err(Fail::Message)?;
        print_answer(&second);
        return Ok((second, false));
    }
    print_lines(&[], &after_no);
    Ok((first, true))
}

fn on_yes() -> [(&'static str, Value); 3] {
    [("force", json!(true)), ("confirmed", json!(true)), ("reload", json!(false))]
}

fn track(mut args: Args) -> Res {
    let graph = args.graph()?;
    let mut body = Body::default();
    flush_reload(&mut args, &mut body);
    if args.flag("--reverse") {
        let project = start()?;
        body.opt("graph", graph);
        body.0.remove("flush");
        return run(&project, "trackReverse", body);
    }
    let (force, no_prompt) = (args.flag("--force"), args.flag("--no-prompt"));
    let project = start()?;
    body.opt("graph", graph).when("force", force);
    if !args.0.is_empty() {
        body.set("paths", args.0.clone());
    }
    let yes = on_yes();
    let q = Question { text: "\nAre you sure you want to remove these? [yes/NO]: ", ask: !no_prompt, on_yes: &yes };
    Ok(asked(&project, "track", body, &q, &files::ask_yes)?.0.exit)
}

fn ingest(mut args: Args) -> Res {
    let graph = args.graph()?;
    let mut body = Body::default();
    flush_reload(&mut args, &mut body);
    let (track, force, no_prompt) = (args.flag("--track"), args.flag("--force"), args.flag("--no-prompt"));
    let project = start()?;
    body.opt("graph", graph).when("track", track).when("force", force);
    if !args.0.is_empty() {
        body.set("paths", args.0.clone());
    }
    let mut yes = on_yes().to_vec();
    yes.push(("track", json!(false)));
    let q = Question { text: "\nAre you sure you want to remove these? [yes/NO]: ", ask: !no_prompt, on_yes: &yes };
    Ok(asked(&project, "ingest", body, &q, &files::ask_yes)?.0.exit)
}

fn project_verb(mut args: Args) -> Res {
    let graph = args.graph()?;
    let mut body = Body::default();
    flush_reload(&mut args, &mut body);
    let (dry_run, force) = (args.flag("--dry-run"), args.flag("--force"));
    let Some(path) = args.first().map(str::to_string) else { return usage(&["Usage: aperas project <path> [--dry-run] [--force] [--flush] [--reload]"]) };
    let project = start()?;
    body.set("path", path).opt("graph", graph).when("dryRun", dry_run).when("force", force);
    let yes = [("force", json!(true)), ("reload", json!(false))];
    let q = Question { text: "Overwrite anyway? [yes/NO]: ", ask: true, on_yes: &yes };
    let (done, declined) = asked(&project, "project", body, &q, &files::ask_yes)?;
    if done.after_no.is_some() && !declined {
        return failed("Unexpected: the path still conflicted after a forced retry.");
    }
    // The service has settled its bookkeeping on the assumption that the file is written: it is written first, and the line that says so comes after.
    if let Some((file, markdown, after_write)) = &done.write {
        files::write_file(file, markdown).map_err(Fail::Message)?;
        print_lines(&[], after_write);
    }
    Ok(done.exit)
}

// -- The entry ------------------------------------------------------------------------------------------------------------------------------------

fn dispatch(verb: &str, rest: &[String]) -> Res {
    let args = Args(rest.to_vec());
    match verb {
        "path" => path(args),
        "show" => show(args),
        "tree" => tree(args),
        "unfold" => unfold(args),
        "fold" | "zoom" => view_verb(verb, args),
        "resolve" => resolve(args),
        "insert" => insert(args),
        "update" => update(args),
        "remove" => remove(args),
        "revive" => revive(args),
        "retype" => retype(args),
        "backlinks" => backlinks(args),
        "flush" => flush(args),
        "reload" => reload(args),
        "check-links" => check_links(args),
        "profile" => profile(args),
        "project" => project_verb(args),
        "track" => track(args),
        "ingest" => ingest(args),
        _ => unreachable!("{verb} is not one of the verbs of this client"),
    }
}

/// Whether this client runs the command line itself: the verb is one of its own and no word asks for help.
fn is_mine(args: &[String]) -> bool {
    matches!(args.first(), Some(verb) if VERBS.contains(&verb.as_str())) && !args[1..].iter().any(|a| a == "--help" || a == "-h")
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    if matches!(args.first().map(String::as_str), Some("--version" | "-v")) {
        let _ = std::io::stdout().lock().write_all(format!("aperas {VERSION}\n").as_bytes());
        return;
    }
    if !is_mine(&args) {
        if args.first().map(String::as_str) == Some("service") {
            // a start or a restart makes another service: what was cached of the one before it is no longer its
            if let Ok(project) = config::find_project() {
                service::drop_cache(&project);
            }
        }
        node::hand_over(&args);
    }
    match dispatch(&args[0], &args[1..]) {
        Ok(code) => std::process::exit(code),
        Err(Fail::Message(message)) => {
            eprintln!("[aperas] Failed: {message}");
            std::process::exit(1);
        }
        Err(Fail::Usage(lines)) => {
            for l in lines {
                eprintln!("{l}");
            }
            std::process::exit(1);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    fn args(a: &[&str]) -> Args {
        Args(a.iter().map(|s| s.to_string()).collect())
    }

    fn words(a: &[&str]) -> Vec<String> {
        a.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn flags_and_options_are_taken_out_of_the_arguments() {
        let mut a = args(&["x", "--flush", "--base", "b", "--flush", "y"]);
        assert!(a.flag("--flush"));
        assert!(!a.flag("--reload"));
        assert_eq!(a.option("--base"), Some("b".to_string()));
        assert_eq!(a.0, words(&["x", "y"]));
        let mut last = args(&["x", "--view"]);
        assert_eq!(last.option("--view"), None);
        assert_eq!(last.0, words(&["x"]));
        assert_eq!(args(&["", "x"]).first(), None);
        let mut d = args(&["x", "--detail", "long", "--view", "v"]);
        assert_eq!(d.option("--detail"), Some("long".to_string()));
        assert_eq!(d.0, words(&["x", "--view", "v"]));
    }

    #[test]
    fn the_graph_flag_is_taken_out_in_both_forms() {
        let mut a = args(&["a", "--graph", "g.x", "b"]);
        assert_eq!(a.graph().ok(), Some(Some("g.x".to_string())));
        assert_eq!(a.0, words(&["a", "b"]));
        assert_eq!(args(&["--graph=h"]).graph().ok(), Some(Some("h".to_string())));
        assert_eq!(args(&["a"]).graph().ok(), Some(None));
        for bad in [&["--graph"][..], &["--graph", "--x"], &["--graph="]] {
            assert!(matches!(args(bad).graph(), Err(Fail::Message(m)) if m == "'--graph' needs the id of a graph of the project: --graph <id>."));
        }
        assert!(matches!(args(&["--graph", "a", "--graph=b"]).graph(), Err(Fail::Message(m)) if m == "'--graph' is given twice; a call acts on one graph."));
    }

    #[test]
    fn missing_arguments_print_the_usage_before_the_service_is_looked_for() {
        // `start` would refuse for want of a project here, so a usage error shows the arguments were read first.
        for verb in ["path", "show", "unfold", "fold", "zoom", "insert", "update", "remove", "revive", "retype", "backlinks", "project", "profile", "resolve"] {
            assert!(matches!(dispatch(verb, &[]), Err(Fail::Usage(_))), "{verb}");
        }
        assert!(matches!(dispatch("revive", &words(&["x", "--after"])), Err(Fail::Usage(_))));
        assert!(matches!(dispatch("retype", &words(&["x", "--to", ""])), Err(Fail::Usage(_))));
        assert!(matches!(dispatch("profile", &words(&["create-view", "v"])), Err(Fail::Usage(_))));
        assert!(matches!(dispatch("profile", &words(&["nothing"])), Err(Fail::Usage(_))));
        assert!(matches!(dispatch("resolve", &words(&["--create-holder", "a", "b"])), Err(Fail::Usage(l)) if l.len() == 1));
        assert!(matches!(dispatch("path", &words(&["--graph"])), Err(Fail::Message(_))));
    }

    #[test]
    fn the_verbs_of_the_client_and_the_ones_that_go_to_node() {
        for v in VERBS {
            assert!(is_mine(&words(&[v, "x"])), "{v}");
            assert!(!is_mine(&words(&[v, "x", "--help"])), "{v} --help");
            assert!(!is_mine(&words(&[v, "-h"])), "{v} -h");
        }
        for v in ["init", "identity", "skill", "service", "serve", "migrate", "nothing", "--help", "-h", ""] {
            assert!(!is_mine(&words(&[v])), "{v}");
        }
        assert!(!is_mine(&[]));
    }

    fn rendered(lines: &[&str], after_no: Option<&[&str]>) -> (u16, String) {
        let mut v = json!({ "ok": true, "lines": lines, "errLines": [], "exit": 0 });
        if let Some(a) = after_no {
            v["afterNo"] = json!(a);
        }
        (200, v.to_string())
    }

    fn sent(seen: &std::sync::Arc<std::sync::Mutex<Vec<String>>>, n: usize) -> Value {
        serde_json::from_str(seen.lock().unwrap()[n].split("\r\n\r\n").nth(1).unwrap()).unwrap()
    }

    fn question<'a>(ask: bool, on_yes: &'a [(&'a str, Value)]) -> Question<'a> {
        Question { text: "Q? ", ask, on_yes }
    }

    #[test]
    fn a_yes_makes_the_call_again_with_the_changes() {
        let (project, seen) = service::tests::fake("yes", vec![rendered(&["held"], Some(&["skipped"])), rendered(&["done"], None)]);
        let mut body = Body::default();
        body.set("paths", json!(["a"])).set("reload", true);
        let asked_text = Cell::new(String::new());
        let yes = on_yes();
        let (answer, declined) = asked(&project, "track", body, &question(true, &yes), &|q| {
            asked_text.set(q.to_string());
            true
        })
        .ok()
        .unwrap();
        assert_eq!((answer.lines, declined, asked_text.take()), (vec!["done".to_string()], false, "Q? ".to_string()));
        assert_eq!(sent(&seen, 0), json!({ "paths": ["a"], "reload": true, "render": true }));
        assert_eq!(sent(&seen, 1), json!({ "paths": ["a"], "reload": false, "force": true, "confirmed": true, "render": true }));
        let _ = std::fs::remove_dir_all(&project.run_dir);
    }

    #[test]
    fn a_no_makes_no_second_call_and_no_prompt_asks_nothing() {
        for (ask, answer) in [(true, false), (false, true)] {
            let (project, seen) = service::tests::fake(if ask { "no" } else { "noprompt" }, vec![rendered(&["held"], Some(&["skipped"]))]);
            let yes = on_yes();
            let asked_once = Cell::new(0);
            let (first, declined) = asked(&project, "track", Body::default(), &question(ask, &yes), &|_| {
                asked_once.set(asked_once.get() + 1);
                answer
            })
            .ok()
            .unwrap();
            assert_eq!((first.lines, declined, asked_once.get(), seen.lock().unwrap().len()), (vec!["held".to_string()], true, if ask { 1 } else { 0 }, 1));
            let _ = std::fs::remove_dir_all(&project.run_dir);
        }
    }

    #[test]
    fn an_answer_with_no_question_is_the_answer() {
        let (project, seen) = service::tests::fake("plain", vec![rendered(&["ok"], None)]);
        let (a, declined) = asked(&project, "track", Body::default(), &question(true, &[]), &|_| panic!("no question")).ok().unwrap();
        assert_eq!((a.lines, declined, seen.lock().unwrap().len()), (vec!["ok".to_string()], false, 1));
        let _ = std::fs::remove_dir_all(&project.run_dir);
    }
}
