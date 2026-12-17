//! The client of Sello Sign's API (`api.sign.sello.tax`, or your own
//! installation's): it signs and verifies electronic tax documents and
//! manages the workspace's organizations, certificates, delegations and API
//! keys, with an API key of one workspace and one environment.
//!
//! ```no_run
//! # async fn run() -> sello_sign::Result<()> {
//! let client = sello_sign::Client::new()?; // SELLO_SIGN_API_KEY: sign_test_… or sign_prod_…
//! let dte = serde_json::json!({ "identificacion": { "version": 1 } });
//! let signed = client.signatures().sign("06140101011011", dte).await?;
//! println!("{}", signed.signature);
//! # Ok(()) }
//! ```

mod client;
mod error;
mod nullable;
mod resources;
mod types;

pub use client::{
    environment_of, Client, ClientBuilder, Document, Empty, Json, Output, Page, PageOf, Request,
    DEFAULT_BASE_URL, SELF, VERSION,
};
pub use error::{ApiError, Error, Result};
pub use resources::*;
pub use types::*;
