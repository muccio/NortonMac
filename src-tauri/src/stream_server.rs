use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use tokio::fs::File;
use tokio::io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt, SeekFrom};
use tokio::net::{TcpListener, TcpStream};

pub struct StreamServer {
    pub port: u16,
    pub token: String,
}

impl StreamServer {
    pub fn start() -> Self {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let pid = std::process::id();
        let token = format!("{:x}{:x}", nanos ^ 0xA5A5_5A5A_F0F0_0F0F, pid);

        let std_listener =
            std::net::TcpListener::bind("127.0.0.1:0").expect("Failed to bind local stream server");
        std_listener
            .set_nonblocking(true)
            .expect("Failed to set nonblocking listener");
        let port = std_listener.local_addr().map(|a| a.port()).unwrap_or(0);
        let token_clone = token.clone();

        std::thread::spawn(move || {
            let rt = tokio::runtime::Builder::new_multi_thread()
                .worker_threads(2)
                .enable_all()
                .build()
                .expect("Failed to build stream runtime");

            rt.block_on(async move {
                let listener = match TcpListener::from_std(std_listener) {
                    Ok(l) => l,
                    Err(_) => return,
                };
                loop {
                    if let Ok((stream, _)) = listener.accept().await {
                        let tok = token_clone.clone();
                        tokio::spawn(async move {
                            let _ = handle_client(stream, &tok).await;
                        });
                    }
                }
            });
        });

        Self { port, token }
    }

    pub fn url_for_path(&self, path: &Path, cache_bust: u64) -> String {
        let encoded = percent_encode(&path.to_string_lossy());
        format!(
            "http://127.0.0.1:{}/stream?token={}&v={}&path={}",
            self.port, self.token, cache_bust, encoded
        )
    }
}

fn percent_encode(input: &str) -> String {
    let mut out = String::with_capacity(input.len() * 2);
    for b in input.as_bytes() {
        match *b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'/' => {
                out.push(*b as char);
            }
            _ => {
                out.push_str(&format!("%{:02X}", b));
            }
        }
    }
    out
}

fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(h), Some(l)) = (
                (bytes[i + 1] as char).to_digit(16),
                (bytes[i + 2] as char).to_digit(16),
            ) {
                out.push(((h << 4) | l) as u8);
                i += 3;
                continue;
            }
        } else if bytes[i] == b'+' {
            out.push(b' ');
            i += 1;
            continue;
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

fn guess_mime(path: &Path) -> &'static str {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_lowercase();
    match ext.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        "bmp" => "image/bmp",
        "ico" => "image/x-icon",
        "tif" | "tiff" => "image/tiff",
        "avif" => "image/avif",
        "heic" | "heif" => "image/heic",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "ogg" | "oga" => "audio/ogg",
        "m4a" => "audio/mp4",
        "aac" => "audio/aac",
        "flac" => "audio/flac",
        "aif" | "aiff" => "audio/aiff",
        "mp4" => "video/mp4",
        "m4v" => "video/x-m4v",
        "mov" => "video/quicktime",
        "webm" => "video/webm",
        "ogv" => "video/ogg",
        "pdf" => "application/pdf",
        _ => "application/octet-stream",
    }
}

async fn handle_client(mut stream: TcpStream, expected_token: &str) -> Result<(), ()> {
    let mut req_buf = vec![0u8; 8192];
    let n = stream.read(&mut req_buf).await.map_err(|_| ())?;
    if n == 0 {
        return Ok(());
    }
    let req_str = String::from_utf8_lossy(&req_buf[..n]);
    let mut lines = req_str.lines();
    let first_line = lines.next().ok_or(())?;
    let mut parts = first_line.split_whitespace();
    let method = parts.next().unwrap_or("GET");
    let target = parts.next().unwrap_or("/");

    if method == "OPTIONS" {
        let resp = "HTTP/1.1 204 No Content\r\nAccess-Control-Allow-Origin: *\r\nAccess-Control-Allow-Methods: GET, HEAD, OPTIONS\r\nAccess-Control-Allow-Headers: Range\r\n\r\n";
        let _ = stream.write_all(resp.as_bytes()).await;
        return Ok(());
    }

    let query = target.split_once('?').map(|(_, q)| q).unwrap_or("");
    let mut req_token = String::new();
    let mut file_path_str = String::new();

    for kv in query.split('&') {
        if let Some((k, v)) = kv.split_once('=') {
            if k == "token" {
                req_token = percent_decode(v);
            } else if k == "path" {
                file_path_str = percent_decode(v);
            }
        }
    }

    if req_token != expected_token || file_path_str.is_empty() {
        let _ = stream
            .write_all(b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n")
            .await;
        return Ok(());
    }

    let path_buf = PathBuf::from(&file_path_str);
    let mut file = match File::open(&path_buf).await {
        Ok(f) => f,
        Err(_) => {
            let _ = stream
                .write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n")
                .await;
            return Ok(());
        }
    };

    let meta = file.metadata().await.map_err(|_| ())?;
    if !meta.is_file() {
        let _ = stream
            .write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n")
            .await;
        return Ok(());
    }
    let total_len = meta.len();
    let mime = guess_mime(&path_buf);

    let mut range_header: Option<String> = None;
    for line in lines {
        if line.is_empty() {
            break;
        }
        if let Some((h, val)) = line.split_once(':') {
            if h.trim().eq_ignore_ascii_case("range") {
                range_header = Some(val.trim().to_string());
                break;
            }
        }
    }

    let is_head = method.eq_ignore_ascii_case("HEAD");

    if let Some(range_val) = range_header {
        if let Some(spec) = range_val.strip_prefix("bytes=") {
            let first_range = spec.split(',').next().unwrap_or("");
            if let Some((s_str, e_str)) = first_range.split_once('-') {
                if total_len == 0 {
                    let hdr = format!(
                        "HTTP/1.1 416 Range Not Satisfiable\r\nContent-Range: bytes */0\r\nAccess-Control-Allow-Origin: *\r\n\r\n"
                    );
                    let _ = stream.write_all(hdr.as_bytes()).await;
                    return Ok(());
                }

                let (start, end) = if s_str.is_empty() {
                    // Suffix byte range: bytes=-500
                    let suffix: u64 = e_str.parse().unwrap_or(0);
                    let st = total_len.saturating_sub(suffix);
                    (st, total_len - 1)
                } else {
                    let st: u64 = s_str.parse().unwrap_or(0);
                    let en: u64 = if e_str.is_empty() {
                        total_len - 1
                    } else {
                        e_str.parse().unwrap_or(total_len - 1).min(total_len - 1)
                    };
                    (st, en)
                };

                if start > end || start >= total_len {
                    let hdr = format!(
                        "HTTP/1.1 416 Range Not Satisfiable\r\nContent-Range: bytes */{}\r\nAccess-Control-Allow-Origin: *\r\n\r\n",
                        total_len
                    );
                    let _ = stream.write_all(hdr.as_bytes()).await;
                    return Ok(());
                }

                let content_len = end - start + 1;
                let hdr = format!(
                    "HTTP/1.1 206 Partial Content\r\nContent-Type: {}\r\nContent-Length: {}\r\nContent-Range: bytes {}-{}/{}\r\nAccept-Ranges: bytes\r\nAccess-Control-Allow-Origin: *\r\nCache-Control: no-cache\r\nConnection: close\r\n\r\n",
                    mime, content_len, start, end, total_len
                );
                stream.write_all(hdr.as_bytes()).await.map_err(|_| ())?;

                if !is_head {
                    file.seek(SeekFrom::Start(start)).await.map_err(|_| ())?;
                    stream_bytes(&mut file, &mut stream, content_len).await?;
                }
                return Ok(());
            }
        }
    }

    let hdr = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: {}\r\nContent-Length: {}\r\nAccept-Ranges: bytes\r\nAccess-Control-Allow-Origin: *\r\nCache-Control: no-cache\r\nConnection: close\r\n\r\n",
        mime, total_len
    );
    stream.write_all(hdr.as_bytes()).await.map_err(|_| ())?;
    if !is_head && total_len > 0 {
        stream_bytes(&mut file, &mut stream, total_len).await?;
    }
    Ok(())
}

async fn stream_bytes(file: &mut File, stream: &mut TcpStream, mut remaining: u64) -> Result<(), ()> {
    let mut buf = vec![0u8; 64 * 1024];
    while remaining > 0 {
        let to_read = (buf.len() as u64).min(remaining) as usize;
        let n = file.read(&mut buf[..to_read]).await.map_err(|_| ())?;
        if n == 0 {
            break;
        }
        stream.write_all(&buf[..n]).await.map_err(|_| ())?;
        remaining -= n as u64;
    }
    let _ = stream.flush().await;
    Ok(())
}
