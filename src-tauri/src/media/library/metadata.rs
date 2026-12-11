//! 音频元数据读取（只读）。
//!
//! 使用 lofty 读取标签与音频属性；任何解析失败都返回错误，由扫描器回退到
//! 文件名，不阻断整次扫描。这里不写回用户文件。

use std::borrow::Cow;
use std::path::Path;

use encoding_rs::GB18030;
use lofty::file::{AudioFile, TaggedFileExt};
use lofty::prelude::{Accessor, ItemKey};
use lofty::read_from_path;

use crate::media::repository::artists::split_artists;

#[derive(Debug, Clone)]
pub struct EmbeddedCover {
  pub bytes: Vec<u8>,
  pub mime: String,
}

#[derive(Debug, Clone, Default)]
pub struct ParsedMetadata {
  pub title: Option<String>,
  pub artists: Vec<String>,
  pub album: Option<String>,
  pub album_artist: Option<String>,
  pub genre: Option<String>,
  pub year: Option<i64>,
  pub track_number: Option<i64>,
  pub disc_number: Option<i64>,
  pub duration_ms: Option<i64>,
  pub bitrate: Option<i64>,
  pub sample_rate: Option<i64>,
  pub channels: Option<i64>,
  pub lyrics: Option<String>,
  pub cover: Option<EmbeddedCover>,
  pub raw: serde_json::Value,
}

/// 文件名兜底：`Artist - Title`、`01 - Title`、`01. Title`、纯标题。
#[must_use]
pub fn parse_filename(path: &Path) -> (Option<String>, Vec<String>) {
  let stem = path
    .file_stem()
    .and_then(|value| value.to_str())
    .unwrap_or("未命名音频")
    .trim();
  let stem = strip_track_prefix(stem);
  if let Some((artist, title)) = stem.split_once(" - ") {
    let artist = artist.trim();
    let title = title.trim();
    if !artist.is_empty() && !title.is_empty() {
      return (Some(title.to_string()), split_artists(artist));
    }
  }
  (Some(stem.to_string()), Vec::new())
}

fn strip_track_prefix(value: &str) -> &str {
  let bytes = value.as_bytes();
  let mut index = 0;
  while index < bytes.len() && bytes[index].is_ascii_digit() {
    index += 1;
  }
  if index == 0 || index >= bytes.len() {
    return value;
  }
  let rest = &value[index..];
  rest.trim_start_matches(['.', '-', '_', ' ']).trim()
}

fn is_cjk(ch: char) -> bool {
  matches!(
    ch as u32,
    0x3000..=0x303F | 0x3400..=0x4DBF | 0x4E00..=0x9FFF | 0xF900..=0xFAFF | 0xFF00..=0xFFEF
  )
}

/// 旧标签的编码还原。
///
/// ID3v1 规范只允许 ISO-8859-1，中文环境里的工具普遍直接写入 GBK 字节，
/// lofty 按 Latin-1 解码后就成了「°®ÇéÓàÎ¶」（实际是「爱情余味」）；
/// 另有少数文件把 UTF-8 字节写进了 Latin-1 帧，会变成「ç±æ」。
///
/// 只在能确认是错位时才改写：整串都落在 U+0000..=U+00FF（说明是按单字节
/// 编码读出来的），且高位字节占比过半（真实中文文本几乎全是高位字节）。
/// 还原结果必须含汉字，否则原样保留——`Mötley Crüe`、`¿Qué?` 这类真正的
/// 西文标题高位字节很少，不会被误判。
#[must_use]
pub fn repair_legacy_text(value: &str) -> Option<String> {
  let mut bytes = Vec::with_capacity(value.len());
  let mut high = 0_usize;
  for ch in value.chars() {
    let code = ch as u32;
    if code > 0xFF {
      return None;
    }
    let byte = u8::try_from(code).ok()?;
    if byte >= 0x80 {
      high += 1;
    }
    bytes.push(byte);
  }
  if high < 2 || high * 2 < bytes.len() {
    return None;
  }
  // 先试「UTF-8 字节被当成 Latin-1」，再试 GBK/GB18030。
  if let Ok(text) = std::str::from_utf8(&bytes) {
    if text.chars().any(is_cjk) {
      return Some(text.to_string());
    }
  }
  let (decoded, _, had_errors) = GB18030.decode(&bytes);
  if had_errors {
    return None;
  }
  let decoded = decoded.into_owned();
  if decoded.chars().any(is_cjk) {
    Some(decoded)
  } else {
    None
  }
}

/// 标签文本的统一清理：去空白 + 还原旧编码。
fn clean_text(raw: &str) -> Option<String> {
  let trimmed = raw.trim();
  if trimmed.is_empty() {
    return None;
  }
  let fixed = repair_legacy_text(trimmed).unwrap_or_else(|| trimmed.to_string());
  let fixed = fixed.trim().to_string();
  if fixed.is_empty() {
    None
  } else {
    Some(fixed)
  }
}

fn non_empty(value: Option<Cow<'_, str>>) -> Option<String> {
  value.as_deref().and_then(clean_text)
}

fn optional_text(value: Option<String>) -> Option<String> {
  value.as_deref().and_then(clean_text)
}

fn to_i64(value: Option<u32>) -> Option<i64> {
  value.map(i64::from)
}

/// 读取标签与属性；文件格式不支持或损坏时返回 Err。
pub fn parse_file(path: &Path) -> Result<ParsedMetadata, String> {
  let tagged = read_from_path(path).map_err(|error| error.to_string())?;
  let tag = tagged.primary_tag().or_else(|| tagged.first_tag());

  let (fallback_title, fallback_artists) = parse_filename(path);
  let mut parsed = ParsedMetadata {
    title: fallback_title,
    artists: fallback_artists,
    ..ParsedMetadata::default()
  };

  if let Some(tag) = tag {
    if let Some(title) = non_empty(tag.title()) {
      parsed.title = Some(title);
    }
    if let Some(artist) = non_empty(tag.artist()) {
      let artists = split_artists(&artist);
      if !artists.is_empty() {
        parsed.artists = artists;
      }
    }
    if let Some(album) = non_empty(tag.album()) {
      parsed.album = Some(album);
    }
    if let Some(genre) = non_empty(tag.genre()) {
      parsed.genre = Some(genre);
    }
    if let Some(album_artist) =
      optional_text(tag.get_string(ItemKey::AlbumArtist).map(str::to_string))
    {
      parsed.album_artist = Some(album_artist);
    }
    parsed.year = tag
      .get_string(ItemKey::Year)
      .and_then(|value| value.trim().get(..4))
      .and_then(|value| value.parse::<i64>().ok());
    parsed.track_number = to_i64(tag.track());
    parsed.disc_number = to_i64(tag.disk());
    parsed.lyrics = optional_text(tag.get_string(ItemKey::Lyrics).map(str::to_string));
    parsed.cover = tag.pictures().first().map(|picture| EmbeddedCover {
      bytes: picture.data().to_vec(),
      mime: picture.mime_type().map_or_else(
        || "image/jpeg".to_string(),
        |mime| mime.as_str().to_string(),
      ),
    });
  }

  let properties = tagged.properties();
  parsed.duration_ms = i64::try_from(properties.duration().as_millis()).ok();
  parsed.bitrate = properties.audio_bitrate().map(i64::from);
  parsed.sample_rate = properties.sample_rate().map(i64::from);
  parsed.channels = properties.channels().map(i64::from);
  parsed.raw = serde_json::json!({
    "title": parsed.title,
    "artists": parsed.artists,
    "album": parsed.album,
    "albumArtist": parsed.album_artist,
    "genre": parsed.genre,
    "year": parsed.year,
    "trackNumber": parsed.track_number,
    "discNumber": parsed.disc_number,
  });

  Ok(parsed)
}

#[cfg(test)]
mod tests {
  use super::repair_legacy_text;

  /// 按字节构造「被当成 Latin-1 读出来」的字符串，避免测试源码本身依赖编码。
  fn as_latin1(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| char::from(*byte)).collect()
  }

  #[test]
  fn repairs_gbk_title_decoded_as_latin1() {
    // 「爱情余味」的 GBK 字节 b0 ae c7 e9 d3 e0 ce b6
    let mojibake = as_latin1(&[0xB0, 0xAE, 0xC7, 0xE9, 0xD3, 0xE0, 0xCE, 0xB6]);
    assert_eq!(repair_legacy_text(&mojibake).as_deref(), Some("爱情余味"));
  }

  #[test]
  fn repairs_gbk_text_mixed_with_ascii() {
    // 「从开始到现在 (Disc 2)」的 GBK 字节 + ASCII 尾巴
    let mut bytes = vec![
      0xB4, 0xD3, 0xBF, 0xAA, 0xCA, 0xBC, 0xB5, 0xBD, 0xCF, 0xD6, 0xD4, 0xDA,
    ];
    bytes.extend_from_slice(b" (Disc 2)");
    assert_eq!(
      repair_legacy_text(&as_latin1(&bytes)).as_deref(),
      Some("从开始到现在 (Disc 2)")
    );
  }

  #[test]
  fn repairs_utf8_decoded_as_latin1() {
    // 「你好」的 UTF-8 字节 e4 bd a0 e5 a5 bd
    let mojibake = as_latin1(&[0xE4, 0xBD, 0xA0, 0xE5, 0xA5, 0xBD]);
    assert_eq!(repair_legacy_text(&mojibake).as_deref(), Some("你好"));
  }

  #[test]
  fn keeps_plain_text_untouched() {
    assert_eq!(repair_legacy_text("Hello"), None);
    assert_eq!(repair_legacy_text("爱情余味"), None);
    assert_eq!(repair_legacy_text("01 - Song.mp3"), None);
  }

  #[test]
  fn keeps_latin_accented_titles_untouched() {
    assert_eq!(repair_legacy_text("Mötley Crüe"), None);
    assert_eq!(repair_legacy_text("Björk - Jóga"), None);
  }
}
