//! What only the caller can do for the verbs that touch the person or the disk: read what is piped or typed on standard input, and write the file `project` hands back.

use std::fs;
use std::io::{ErrorKind, IsTerminal, Read, Write};
use std::path::Path;

/// The text of standard input, whatever it holds.
pub fn read_stdin() -> String {
    let mut buf = Vec::new();
    let _ = std::io::stdin().lock().read_to_end(&mut buf);
    String::from_utf8_lossy(&buf).into_owned()
}

/// The text piped to standard input: nothing when standard input is a terminal or holds nothing.
pub fn read_stdin_if_piped() -> Option<String> {
    if std::io::stdin().is_terminal() {
        return None;
    }
    let text = read_stdin();
    (!text.is_empty()).then_some(text)
}

/// The first line of `input`, up to a line feed or a carriage return or the end of the input; `None` when the input is closed with nothing in it. It reads no further than that line, so what follows stays for the next reader.
fn first_line(input: &mut impl Read) -> Option<String> {
    let mut line = Vec::new();
    let mut byte = [0u8; 1];
    loop {
        match input.read(&mut byte) {
            Ok(0) => break,
            Ok(_) if byte[0] == b'\n' || byte[0] == b'\r' => return Some(String::from_utf8_lossy(&line).into_owned()),
            Ok(_) => line.push(byte[0]),
            Err(e) if e.kind() == ErrorKind::Interrupted => continue,
            Err(_) => break,
        }
    }
    (!line.is_empty()).then(|| String::from_utf8_lossy(&line).into_owned())
}

fn is_yes(answer: Option<String>) -> bool {
    matches!(answer.unwrap_or_default().trim().to_lowercase().as_str(), "yes" | "y")
}

/// Writes `question` to standard output and answers whether the person said yes (`yes` or `y`); a closed or silent standard input is no.
pub fn ask_yes(question: &str) -> bool {
    {
        let mut out = std::io::stdout().lock();
        let _ = out.write_all(question.as_bytes());
        let _ = out.flush();
    }
    is_yes(first_line(&mut std::io::stdin().lock()))
}

/// Makes the directories of `file` and writes `markdown` to it.
pub fn write_file(file: &str, markdown: &str) -> Result<(), String> {
    if let Some(dir) = Path::new(file).parent().filter(|d| !d.as_os_str().is_empty()) {
        fs::create_dir_all(dir).map_err(|e| format!("cannot make the directory {}: {e}", dir.display()))?;
    }
    fs::write(file, markdown).map_err(|e| format!("cannot write {file}: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_answer_is_the_first_line() {
        assert_eq!(first_line(&mut "yes\nmore".as_bytes()), Some("yes".to_string()));
        assert_eq!(first_line(&mut "y\r\n".as_bytes()), Some("y".to_string()));
        assert_eq!(first_line(&mut "no".as_bytes()), Some("no".to_string()));
        assert_eq!(first_line(&mut "".as_bytes()), None);
    }

    #[test]
    fn only_yes_and_y_are_yes() {
        assert!(is_yes(Some(" Yes ".into())));
        assert!(is_yes(Some("y".into())));
        assert!(!is_yes(Some("yeah".into())));
        assert!(!is_yes(Some("".into())));
        assert!(!is_yes(None));
    }

    #[test]
    fn a_file_is_written_with_its_directories() {
        let dir = std::env::temp_dir().join(format!("aperas-client-files-{}", std::process::id()));
        let file = dir.join("a/b/c.md");
        write_file(file.to_str().unwrap(), "text\n").unwrap();
        assert_eq!(fs::read_to_string(&file).unwrap(), "text\n");
        let blocked = dir.join("a/b/c.md/d.md");
        assert!(write_file(blocked.to_str().unwrap(), "x").is_err());
        fs::remove_dir_all(&dir).unwrap();
    }
}
