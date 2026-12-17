use std::fmt;

use crate::types::ProblemDetails;

/// Every error the SDK returns.
#[derive(Debug)]
pub enum Error {
    /// Sello Sign answered with an error.
    Api(Box<ApiError>),
    /// Sello Sign couldn't be reached, or the connection dropped.
    Connection(reqwest::Error),
    /// The request took longer than its timeout.
    Timeout,
    /// An answer that isn't what the contract says, or a document that
    /// can't be written as JSON.
    Decode(serde_json::Error),
    /// The client can't be made as it was set up (no API key…).
    Config(String),
}

/// An error Sello Sign answered with: its status and its problem (RFC 9457),
/// whose `r#type` says which one —compare it with [`crate::problem_types`]— and
/// whose `detail` is written for a person, in Spanish.
#[derive(Debug, Clone)]
pub struct ApiError {
    pub status: u16,
    pub problem: ProblemDetails,
}

impl ApiError {
    /// Whether the problem is of `type`, one of [`crate::problem_types`].
    pub fn is_problem(&self, r#type: &str) -> bool {
        self.problem.r#type == r#type
    }
}

impl Error {
    /// The API's error, if it's one.
    pub fn api(&self) -> Option<&ApiError> {
        match self {
            Error::Api(e) => Some(e),
            _ => None,
        }
    }

    /// Whether it's the API's problem of `type`.
    pub fn is_problem(&self, r#type: &str) -> bool {
        self.api().is_some_and(|e| e.is_problem(r#type))
    }
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Error::Api(e) => {
                write!(f, "sign: {} {}", e.status, e.problem.title)?;
                if let Some(d) = &e.problem.detail {
                    write!(f, ": {d}")?;
                }
                if !e.problem.r#type.is_empty() && e.problem.r#type != "about:blank" {
                    write!(f, " ({})", e.problem.r#type)?;
                }
                Ok(())
            }
            Error::Connection(e) => write!(f, "sign: {e}"),
            Error::Timeout => write!(f, "sign: the request timed out"),
            Error::Decode(e) => write!(f, "sign: decoding: {e}"),
            Error::Config(m) => write!(f, "sign: {m}"),
        }
    }
}

impl std::error::Error for Error {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Error::Connection(e) => Some(e),
            Error::Decode(e) => Some(e),
            _ => None,
        }
    }
}

/// The SDK's result.
pub type Result<T, E = Error> = std::result::Result<T, E>;
