use crate::generated::protocol::*;
use serde::{Deserialize, Serialize};

/// Only the prefix successfully written by the host may be offered on reconnect.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct LogCheckpoint {
    pub size: u32,
    pub block_size: u16,
    pub crc32: u32,
    pub offset: u32,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum LogAction {
    Ignore,
    Progress,
    Start {
        checkpoint: LogCheckpoint,
        write: Vec<u8>,
    },
    /// Write the contiguous prefix to disk before sending the next request.
    Request {
        offset: u32,
        data: Vec<u8>,
        write: Vec<u8>,
    },
    Verify {
        offset: u32,
        data: Vec<u8>,
    },
    Ack {
        write: Vec<u8>,
        valid: bool,
    },
    Fail {
        code: &'static str,
    },
}

#[derive(Default)]
pub struct LogArchive {
    session: Option<Session>,
}

struct Session {
    sid: u32,
    file: LogCheckpoint,
    count: u32,
    next: u32,
    window_end: u32,
    retries: usize,
    pending: Vec<u8>,
    verifying: bool,
}

const INVALID: LogAction = LogAction::Fail {
    code: "invalid_archive",
};

// Callers check the entire fixed header before reading any fields.
fn word(packet: &[u8], at: usize) -> u32 {
    u32::from_le_bytes(packet[at..at + 4].try_into().expect("checked header"))
}
fn short(packet: &[u8], at: usize) -> u16 {
    u16::from_le_bytes(packet[at..at + 2].try_into().expect("checked header"))
}
fn nack(packet: &[u8]) -> LogAction {
    if packet.len() != LOG_ARCHIVE_NACK_FIXED_LENGTH {
        return INVALID;
    }
    LogAction::Fail {
        code: match packet[LOG_ARCHIVE_NACK_REASON_OFFSET] {
            LOG_ARCHIVE_NO_LOGS => "no_logs",
            LOG_ARCHIVE_PACK_FAILED => "pack_failed",
            LOG_ARCHIVE_SESSION_MISMATCH => "session_mismatch",
            _ => "invalid_archive",
        },
    }
}

impl LogArchive {
    pub fn start(&mut self, mtu: u16, packet: &[u8], resume: Option<LogCheckpoint>) -> LogAction {
        if packet.starts_with(&[LOG_ARCHIVE_MAGIC, LOG_ARCHIVE_NACK]) {
            return nack(packet);
        }
        if !packet.starts_with(&[LOG_ARCHIVE_MAGIC, LOG_ARCHIVE_START]) {
            return LogAction::Ignore;
        }
        self.session = None;
        if packet.len() != LOG_ARCHIVE_START_FIXED_LENGTH || mtu < 23 {
            return INVALID;
        }
        let size = word(packet, LOG_ARCHIVE_START_SIZE_OFFSET);
        if size as usize > LOG_ARCHIVE_MAX_BYTES {
            return LogAction::Fail { code: "too_large" };
        }
        let block_size = short(packet, LOG_ARCHIVE_START_BLOCK_SIZE_OFFSET);
        let count = word(packet, LOG_ARCHIVE_START_BLOCK_COUNT_OFFSET);
        if size == 0
            || usize::from(block_size) + LOG_ARCHIVE_BLOCK_MINIMUM_LENGTH
                != (usize::from(mtu) - 3).min(LOG_ARCHIVE_MAX_PACKET)
            || count != size.div_ceil(u32::from(block_size))
        {
            return INVALID;
        }
        let crc32 = word(packet, LOG_ARCHIVE_START_CRC32_OFFSET);
        let offset = resume
            .filter(|cp| {
                cp.size == size
                    && cp.block_size == block_size
                    && cp.crc32 == crc32
                    && (cp.offset == size
                        || (cp.offset < size && cp.offset.is_multiple_of(u32::from(block_size))))
            })
            .map_or(0, |cp| cp.offset);
        let checkpoint = LogCheckpoint {
            size,
            block_size,
            crc32,
            offset,
        };
        let mut session = Session {
            sid: word(packet, LOG_ARCHIVE_START_SESSION_ID_OFFSET),
            file: checkpoint,
            count,
            next: offset.div_ceil(u32::from(block_size)),
            window_end: 0,
            retries: 0,
            pending: Vec::new(),
            verifying: false,
        };
        let write = session.request();
        self.session = Some(session);
        LogAction::Start { checkpoint, write }
    }

    pub fn push(&mut self, packet: &[u8]) -> LogAction {
        let Some(s) = self.session.as_mut() else {
            return INVALID;
        };
        if s.verifying {
            return INVALID;
        }
        let [LOG_ARCHIVE_MAGIC, op, ..] = packet else {
            return LogAction::Ignore;
        };
        match *op {
            LOG_ARCHIVE_NACK => nack(packet),
            LOG_ARCHIVE_END => {
                if packet.len() != LOG_ARCHIVE_END_FIXED_LENGTH {
                    return INVALID;
                }
                if word(packet, LOG_ARCHIVE_END_SESSION_ID_OFFSET) != s.sid {
                    return LogAction::Ignore;
                }
                if word(packet, LOG_ARCHIVE_END_BLOCK_COUNT_OFFSET) != s.count {
                    return INVALID;
                }
                if s.next != s.count {
                    return s.advance();
                }
                s.verifying = true;
                LogAction::Verify {
                    offset: s.file.offset,
                    data: std::mem::take(&mut s.pending),
                }
            }
            LOG_ARCHIVE_BLOCK => s.block(packet),
            _ => LogAction::Ignore,
        }
    }

    pub fn timeout(&mut self) -> LogAction {
        match self.session.as_mut() {
            Some(s) if !s.verifying => s.advance(),
            _ => INVALID,
        }
    }

    pub fn finish(&mut self, length: u32, crc32: u32) -> LogAction {
        let Some(s) = self.session.take() else {
            return INVALID;
        };
        if !s.verifying {
            return INVALID;
        }
        let valid = length == s.file.size && crc32 == s.file.crc32;
        let mut write = vec![LOG_ARCHIVE_MAGIC, LOG_ARCHIVE_END_ACK];
        write.extend(s.sid.to_le_bytes());
        write.push(u8::from(valid));
        LogAction::Ack { write, valid }
    }
}

impl Session {
    fn request(&mut self) -> Vec<u8> {
        // If only END was lost, replay the final block without appending it twice.
        let from = self.next.min(self.count - 1);
        self.window_end = self.count.min(from + LOG_ARCHIVE_WINDOW as u32);
        let mut write = vec![LOG_ARCHIVE_MAGIC, LOG_ARCHIVE_REQUEST];
        write.extend(self.sid.to_le_bytes());
        write.extend(from.to_le_bytes());
        write
    }

    fn advance(&mut self) -> LogAction {
        if self.pending.is_empty() {
            if self.retries >= LOG_ARCHIVE_RETRIES {
                return LogAction::Fail { code: "timeout" };
            }
            self.retries += 1;
        } else {
            self.retries = 0;
        }
        let data = std::mem::take(&mut self.pending);
        let offset = self.file.offset;
        self.file.offset += data.len() as u32;
        LogAction::Request {
            offset,
            data,
            write: self.request(),
        }
    }

    fn block(&mut self, packet: &[u8]) -> LogAction {
        if packet.len() < LOG_ARCHIVE_BLOCK_MINIMUM_LENGTH {
            return INVALID;
        }
        if word(packet, LOG_ARCHIVE_BLOCK_SESSION_ID_OFFSET) != self.sid {
            return LogAction::Ignore;
        }
        let seq = word(packet, LOG_ARCHIVE_BLOCK_SEQUENCE_OFFSET);
        if seq < self.next || seq >= self.window_end {
            return LogAction::Ignore;
        }
        if seq != self.next {
            return if seq + 1 == self.window_end {
                self.advance()
            } else {
                LogAction::Ignore
            };
        }
        let data = &packet[LOG_ARCHIVE_BLOCK_MINIMUM_LENGTH..];
        let block = u32::from(self.file.block_size);
        let remaining = self.file.size - seq * block;
        if usize::from(short(packet, LOG_ARCHIVE_BLOCK_LENGTH_OFFSET)) != data.len()
            || data.len() != remaining.min(block) as usize
        {
            return INVALID;
        }
        self.pending.extend_from_slice(data);
        self.next += 1;
        if self.next == self.window_end && self.next < self.count {
            self.advance()
        } else {
            LogAction::Progress
        }
    }
}
