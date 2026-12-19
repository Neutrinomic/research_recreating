#![feature(arbitrary_self_types_pointers)]
#![allow(dead_code, unused_imports)]
pub use release_images::{Manifest, Status};
mod releases {
    include!("../src/releases/mod.rs");
    #[cfg(test)]
    mod graph_test {
        include!("graph.rs");
    }
}
