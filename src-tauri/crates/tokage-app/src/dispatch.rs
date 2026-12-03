//! One command registry for the desktop shell and `tokage serve`.
//!
//! Add a command with the [`command!`] macro next to its function. Both products call
//! [`invoke`]; neither keeps a second list.

use std::sync::Arc;

use serde_json::Value;

use crate::Host;

pub type InvokeFut = std::pin::Pin<Box<dyn std::future::Future<Output = Result<Value, String>> + Send>>;
pub type InvokeFn = fn(Arc<Host>, Value) -> InvokeFut;

pub struct Cmd {
    pub name: &'static str,
    pub call: InvokeFn,
}

inventory::collect!(Cmd);

/// Runs one application command. `args` is the camelCase object the React UI already sends.
pub async fn invoke(host: Arc<Host>, command: &str, args: Value) -> Result<Value, String> {
    host.enforce_roots(&args)?;
    for cmd in inventory::iter::<Cmd> {
        if cmd.name == command {
            return (cmd.call)(host, args).await;
        }
    }
    Err(format!("Unknown command: {command}"))
}

/// Declares a command and registers it for the desktop app and the server.
///
/// Argument names are camelCased the same way Tauri mapped them. Mark each `Option`
/// argument with `#[serde(default)]` so an omitted field stays empty instead of failing.
/// The first parameter is always `host`. It is written at the call site so the body
/// can use that same name. JSON arguments follow it.
#[macro_export]
macro_rules! command {
    (
        $(#[$meta:meta])*
        $vis:vis async fn $name:ident (
            $host:ident $(, $(#[$arg_meta:meta])* $arg:ident : $ty:ty)* $(,)?
        ) -> Result<$ok:ty, String> $body:block
    ) => {
        $(#[$meta])*
        #[allow(unused_variables)]
        $vis async fn $name(
            $host: std::sync::Arc<$crate::Host>,
            $($arg: $ty),*
        ) -> Result<$ok, String> $body
        $crate::command!(@reg $name, async, result ($($(#[$arg_meta])* $arg : $ty),*));
    };
    (
        $(#[$meta:meta])*
        $vis:vis async fn $name:ident (
            $host:ident $(, $(#[$arg_meta:meta])* $arg:ident : $ty:ty)* $(,)?
        ) -> $ret:ty $body:block
    ) => {
        $(#[$meta])*
        #[allow(unused_variables)]
        $vis async fn $name(
            $host: std::sync::Arc<$crate::Host>,
            $($arg: $ty),*
        ) -> $ret $body
        $crate::command!(@reg $name, async, plain ($($(#[$arg_meta])* $arg : $ty),*));
    };
    (
        $(#[$meta:meta])*
        $vis:vis fn $name:ident (
            $host:ident $(, $(#[$arg_meta:meta])* $arg:ident : $ty:ty)* $(,)?
        ) -> Result<$ok:ty, String> $body:block
    ) => {
        $(#[$meta])*
        #[allow(unused_variables)]
        $vis fn $name(
            $host: std::sync::Arc<$crate::Host>,
            $($arg: $ty),*
        ) -> Result<$ok, String> $body
        $crate::command!(@reg $name, sync, result ($($(#[$arg_meta])* $arg : $ty),*));
    };
    (
        $(#[$meta:meta])*
        $vis:vis fn $name:ident (
            $host:ident $(, $(#[$arg_meta:meta])* $arg:ident : $ty:ty)* $(,)?
        ) -> $ret:ty $body:block
    ) => {
        $(#[$meta])*
        #[allow(unused_variables)]
        $vis fn $name(
            $host: std::sync::Arc<$crate::Host>,
            $($arg: $ty),*
        ) -> $ret $body
        $crate::command!(@reg $name, sync, plain ($($(#[$arg_meta])* $arg : $ty),*));
    };
    (@reg $name:ident, async, result ($($(#[$arg_meta:meta])* $arg:ident : $ty:ty),*)) => {
        paste::paste! {
            fn [<__invoke_ $name>](
                host: std::sync::Arc<$crate::Host>,
                args: serde_json::Value,
            ) -> $crate::dispatch::InvokeFut {
                Box::pin(async move {
                    #[derive(serde::Deserialize)]
                    #[serde(rename_all = "camelCase")]
                    struct Args { $($(#[$arg_meta])* $arg: $ty,)* }
                    let parsed: Args = serde_json::from_value(args).map_err(|e| e.to_string())?;
                    let _ = &parsed;
                    let value = $name(host $(, parsed.$arg)*).await?;
                    serde_json::to_value(value).map_err(|e| e.to_string())
                })
            }
            inventory::submit! {
                $crate::dispatch::Cmd {
                    name: stringify!($name),
                    call: [<__invoke_ $name>],
                }
            }
        }
    };
    (@reg $name:ident, async, plain ($($(#[$arg_meta:meta])* $arg:ident : $ty:ty),*)) => {
        paste::paste! {
            fn [<__invoke_ $name>](
                host: std::sync::Arc<$crate::Host>,
                args: serde_json::Value,
            ) -> $crate::dispatch::InvokeFut {
                Box::pin(async move {
                    #[derive(serde::Deserialize)]
                    #[serde(rename_all = "camelCase")]
                    struct Args { $($(#[$arg_meta])* $arg: $ty,)* }
                    let parsed: Args = serde_json::from_value(args).map_err(|e| e.to_string())?;
                    let _ = &parsed;
                    let value = $name(host $(, parsed.$arg)*).await;
                    serde_json::to_value(value).map_err(|e| e.to_string())
                })
            }
            inventory::submit! {
                $crate::dispatch::Cmd {
                    name: stringify!($name),
                    call: [<__invoke_ $name>],
                }
            }
        }
    };
    (@reg $name:ident, sync, result ($($(#[$arg_meta:meta])* $arg:ident : $ty:ty),*)) => {
        paste::paste! {
            fn [<__invoke_ $name>](
                host: std::sync::Arc<$crate::Host>,
                args: serde_json::Value,
            ) -> $crate::dispatch::InvokeFut {
                Box::pin(async move {
                    #[derive(serde::Deserialize)]
                    #[serde(rename_all = "camelCase")]
                    struct Args { $($(#[$arg_meta])* $arg: $ty,)* }
                    let parsed: Args = serde_json::from_value(args).map_err(|e| e.to_string())?;
                    let _ = &parsed;
                    let value = $name(host $(, parsed.$arg)*)?;
                    serde_json::to_value(value).map_err(|e| e.to_string())
                })
            }
            inventory::submit! {
                $crate::dispatch::Cmd {
                    name: stringify!($name),
                    call: [<__invoke_ $name>],
                }
            }
        }
    };
    (@reg $name:ident, sync, plain ($($(#[$arg_meta:meta])* $arg:ident : $ty:ty),*)) => {
        paste::paste! {
            fn [<__invoke_ $name>](
                host: std::sync::Arc<$crate::Host>,
                args: serde_json::Value,
            ) -> $crate::dispatch::InvokeFut {
                Box::pin(async move {
                    #[derive(serde::Deserialize)]
                    #[serde(rename_all = "camelCase")]
                    struct Args { $($(#[$arg_meta])* $arg: $ty,)* }
                    let parsed: Args = serde_json::from_value(args).map_err(|e| e.to_string())?;
                    let _ = &parsed;
                    let value = $name(host $(, parsed.$arg)*);
                    serde_json::to_value(value).map_err(|e| e.to_string())
                })
            }
            inventory::submit! {
                $crate::dispatch::Cmd {
                    name: stringify!($name),
                    call: [<__invoke_ $name>],
                }
            }
        }
    };
}

#[cfg(test)]
mod tests {
    #[test]
    fn command_names_are_unique() {
        let mut seen = std::collections::BTreeSet::new();
        for cmd in inventory::iter::<super::Cmd> {
            assert!(seen.insert(cmd.name), "duplicate command {}", cmd.name);
        }
        assert!(seen.contains("build_info"), "build_info was not registered");
        assert!(seen.contains("path_is_dir"), "path_is_dir was not registered");
        assert!(seen.len() > 150, "only {} commands were registered", seen.len());
    }
}
