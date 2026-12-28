[package]
name = "architecture"
edition = "v0.13.3"
version = "0.1.0"

[dependencies]
ael = { path = ".gen/ael" }

[ael]
# Repository-relative globs excluded from source indexing: tests import across layers by design.
ignore = ["**/__tests__/**", "data-pipeline/tests/**", "**/node_modules/**", "frontend/dist/**"]
