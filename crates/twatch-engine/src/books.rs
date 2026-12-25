//! Downloading remote book files into the local library root.

use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use futures_util::StreamExt;
use tokio::io::AsyncWriteExt;

use twatch_core::config::paths;

const MAX_BOOK_BYTES: u64 = 250 * 1024 * 1024;
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(120);

#[derive(Debug)]
pub enum BookImportError {
    InvalidUrl(&'static str),
    Download(String),
    Io(anyhow::Error),
}

/// Download a book from an explicit HTTP(S) URL into the downloads root.
pub async fn download_book(download_dir: &Path, raw_url: &str) -> Result<PathBuf, BookImportError> {
    let url = reqwest::Url::parse(raw_url.trim())
        .map_err(|_| BookImportError::InvalidUrl("book URL is invalid"))?;
    if !matches!(url.scheme(), "http" | "https") {
        return Err(BookImportError::InvalidUrl("book URL must use HTTP or HTTPS"));
    }
    let filename =
        filename(&url).ok_or(BookImportError::InvalidUrl("book URL has no file name"))?;
    let books_dir = paths::books_dir(download_dir);
    tokio::fs::create_dir_all(&books_dir)
        .await
        .map_err(|error| BookImportError::Io(error.into()))?;
    let destination = unique_destination(&books_dir, &filename);
    let temporary = books_dir.join(format!(
        ".download-{}-{}",
        std::process::id(),
        SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |time| time.as_nanos())
    ));

    let client = reqwest::Client::builder()
        .timeout(DOWNLOAD_TIMEOUT)
        .redirect(reqwest::redirect::Policy::limited(3))
        .user_agent("twatch-book-import/0.1")
        .build()
        .map_err(|error| BookImportError::Io(error.into()))?;
    if let Err(error) = download(&client, url, &temporary).await {
        let _ = tokio::fs::remove_file(&temporary).await;
        return Err(BookImportError::Download(error.to_string()));
    }
    tokio::fs::rename(&temporary, &destination)
        .await
        .map_err(|error| BookImportError::Io(error.into()))?;
    Ok(destination)
}

async fn download(client: &reqwest::Client, url: reqwest::Url, path: &Path) -> anyhow::Result<()> {
    let response = client.get(url).send().await?;
    if !response.status().is_success() {
        anyhow::bail!("book source returned HTTP {}", response.status());
    }
    if response.content_length().is_some_and(|length| length > MAX_BOOK_BYTES) {
        anyhow::bail!("book file is too large");
    }
    let mut file = tokio::fs::File::create(path).await?;
    let mut written = 0_u64;
    let mut stream = response.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk?;
        written += chunk.len() as u64;
        if written > MAX_BOOK_BYTES {
            anyhow::bail!("book file is too large");
        }
        file.write_all(&chunk).await?;
    }
    file.flush().await?;
    Ok(())
}

fn filename(url: &reqwest::Url) -> Option<String> {
    let raw = url.path_segments()?.next_back()?;
    let raw = raw.replace("%20", " ").replace("%2F", "/");
    let name = Path::new(&raw).file_name()?.to_str()?.trim();
    if name.is_empty() {
        return None;
    }
    let extension = Path::new(name).extension()?.to_str()?.to_ascii_lowercase();
    if !matches!(extension.as_str(), "pdf" | "epub" | "txt" | "mobi" | "azw3" | "cbz" | "cbr") {
        return None;
    }
    let mut clean = name
        .chars()
        .map(|character| {
            if character.is_ascii_alphanumeric() || matches!(character, '.' | '_' | '-' | ' ') {
                character
            } else {
                '_'
            }
        })
        .collect::<String>();
    if clean.len() > 180 {
        clean.truncate(180);
    }
    Some(clean)
}

fn unique_destination(directory: &Path, filename: &str) -> PathBuf {
    let candidate = directory.join(filename);
    if !candidate.exists() {
        return candidate;
    }
    let path = Path::new(filename);
    let stem = path.file_stem().and_then(|value| value.to_str()).unwrap_or("book");
    let extension = path.extension().and_then(|value| value.to_str()).unwrap_or("bin");
    for index in 1..10_000 {
        let candidate = directory.join(format!("{stem}-{index}.{extension}"));
        if !candidate.exists() {
            return candidate;
        }
    }
    directory.join(filename)
}

#[cfg(test)]
mod tests {
    use super::{filename, unique_destination};

    #[test]
    fn extracts_supported_book_filenames() {
        let url = reqwest::Url::parse("https://example.test/path/My%20Book.pdf").unwrap();
        assert_eq!(filename(&url).as_deref(), Some("My Book.pdf"));
        let unsupported = reqwest::Url::parse("https://example.test/path/book.zip").unwrap();
        assert_eq!(filename(&unsupported), None);
    }

    #[test]
    fn chooses_a_unique_destination() {
        let dir = std::env::temp_dir().join(format!("twatch-books-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("book.pdf"), b"existing").unwrap();
        assert_eq!(unique_destination(&dir, "book.pdf"), dir.join("book-1.pdf"));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
