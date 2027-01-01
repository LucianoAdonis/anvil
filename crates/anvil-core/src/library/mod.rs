//! The shared model library: find model files, read their headers, estimate whether they fit,
//! and expose one file to several engines without copying it.

pub mod adopt;
pub mod builds;
pub mod budget;
pub mod catalog;
pub mod fit;
pub mod gguf;
pub mod hub;
pub mod link;
pub mod maintenance;
pub mod mlx;
pub mod relocate;
pub mod remove;
pub mod scan;
pub mod shared;
pub mod specialized;
pub mod vision;
