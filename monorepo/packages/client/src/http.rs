//! One HTTP/1.1 request on the unix socket of the service, written by hand: the client sends `Connection: close` and reads one answer.

use std::io::{self, Read, Write};
use std::os::unix::net::UnixStream;
use std::path::Path;
use std::time::Duration;

pub struct Answer {
    pub status: u16,
    pub body: Vec<u8>,
}

fn find(hay: &[u8], needle: &[u8]) -> Option<usize> {
    hay.windows(needle.len()).position(|w| w == needle)
}

/// Sends `method path` with a JSON `body` (when there is one) and reads the answer. With `timeout`, the connection, the write and each read give up after it (an `Err` of kind `TimedOut` or `WouldBlock`).
pub fn call(socket: &Path, method: &str, path: &str, body: Option<&str>, timeout: Option<Duration>) -> io::Result<Answer> {
    call_with_headers(socket, method, path, body, timeout, &[])
}

/// `call` with more request headers, each a name and a value on one line.
pub fn call_with_headers(socket: &Path, method: &str, path: &str, body: Option<&str>, timeout: Option<Duration>, headers: &[(&str, &str)]) -> io::Result<Answer> {
    let mut stream = UnixStream::connect(socket)?;
    stream.set_read_timeout(timeout)?;
    stream.set_write_timeout(timeout)?;
    let payload = body.unwrap_or("");
    let mut head = format!("{method} {path} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\nAccept: application/json\r\n");
    for (name, value) in headers {
        head.push_str(&format!("{name}: {value}\r\n"));
    }
    if body.is_some() {
        head.push_str(&format!("Content-Type: application/json\r\nContent-Length: {}\r\n", payload.len()));
    }
    head.push_str("\r\n");
    head.push_str(payload);
    stream.write_all(head.as_bytes())?;

    let mut buf: Vec<u8> = Vec::with_capacity(8192);
    let mut chunk = [0u8; 65536];
    let header_end = loop {
        if let Some(i) = find(&buf, b"\r\n\r\n") {
            break i;
        }
        let n = stream.read(&mut chunk)?;
        if n == 0 {
            return Err(io::Error::new(io::ErrorKind::UnexpectedEof, "the service closed the connection before its answer"));
        }
        buf.extend_from_slice(&chunk[..n]);
    };
    let head_text = String::from_utf8_lossy(&buf[..header_end]).into_owned();
    let mut lines = head_text.split("\r\n");
    let status_line = lines.next().unwrap_or("");
    let status: u16 = status_line.split(' ').nth(1).and_then(|s| s.parse().ok()).ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, format!("bad status line: {status_line}")))?;
    let mut content_length: Option<usize> = None;
    let mut chunked = false;
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            let k = k.trim().to_ascii_lowercase();
            if k == "content-length" {
                content_length = v.trim().parse().ok();
            } else if k == "transfer-encoding" && v.trim().eq_ignore_ascii_case("chunked") {
                chunked = true;
            }
        }
    }
    let mut body_bytes: Vec<u8> = buf[header_end + 4..].to_vec();
    if chunked {
        loop {
            if let Some(decoded) = decode_chunked(&body_bytes) {
                return Ok(Answer { status, body: decoded });
            }
            let n = stream.read(&mut chunk)?;
            if n == 0 {
                return Err(io::Error::new(io::ErrorKind::UnexpectedEof, "the service closed the connection in the middle of its answer"));
            }
            body_bytes.extend_from_slice(&chunk[..n]);
        }
    }
    match content_length {
        Some(len) => {
            while body_bytes.len() < len {
                let n = stream.read(&mut chunk)?;
                if n == 0 {
                    return Err(io::Error::new(io::ErrorKind::UnexpectedEof, "the service closed the connection in the middle of its answer"));
                }
                body_bytes.extend_from_slice(&chunk[..n]);
            }
            body_bytes.truncate(len);
        }
        None => loop {
            let n = stream.read(&mut chunk)?;
            if n == 0 {
                break;
            }
            body_bytes.extend_from_slice(&chunk[..n]);
        },
    }
    Ok(Answer { status, body: body_bytes })
}

/// The body of a complete chunked message, or `None` while the last chunk has not arrived.
fn decode_chunked(data: &[u8]) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    let mut at = 0;
    loop {
        let line_end = find(&data[at..], b"\r\n")? + at;
        let size = usize::from_str_radix(std::str::from_utf8(&data[at..line_end]).ok()?.split(';').next()?.trim(), 16).ok()?;
        at = line_end + 2;
        if size == 0 {
            return Some(out);
        }
        if data.len() < at + size + 2 {
            return None;
        }
        out.extend_from_slice(&data[at..at + size]);
        at += size + 2;
    }
}

/// The path segment for an id: unreserved characters as they are, every other byte as `%XX`.
pub fn segment(s: &str) -> String {
    let mut out = String::new();
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || b"-._~".contains(&b) {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chunked_bodies_decode_once_complete() {
        assert_eq!(decode_chunked(b"5\r\nhello\r\n0\r\n\r\n"), Some(b"hello".to_vec()));
        assert_eq!(decode_chunked(b"5\r\nhel"), None);
        assert_eq!(decode_chunked(b"3\r\nabc\r\n2\r\nde\r\n0\r\n\r\n"), Some(b"abcde".to_vec()));
    }

    #[test]
    fn segments_are_escaped() {
        assert_eq!(segment("aperas.prj"), "aperas.prj");
        assert_eq!(segment("a b/c"), "a%20b%2Fc");
    }
}
