//! The taskbar jump list as data: which entries, and the command line each one launches. Pure, so it
//! is tested on its own; `winint.rs` (Windows only) hands the entries to the shell.
//!
//! Colibri builds the model (jumplist.colibri) and gives it as JSON:
//! `{"tasks": [{"title", "args": [..], "description"?}], "recent_title": "Recent notes", "recent": [..]}`.

use serde_json::Value;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Item {
    pub title: String,
    /// The program's own arguments (`--new-note`, `--open=<vault>|<path>`).
    pub args: Vec<String>,
    pub description: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Model {
    pub tasks: Vec<Item>,
    pub recent_title: String,
    pub recent: Vec<Item>,
}

/// An entry ready for the shell: the full argument string of the launcher (prefix and item arguments,
/// quoted for `CommandLineToArgvW`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Entry {
    pub title: String,
    pub arguments: String,
    pub description: String,
}

const MAX_ITEMS: usize = 20;

pub fn parse_model(json: &str) -> Result<Model, String> {
    let doc: Value = serde_json::from_str(json).map_err(|e| format!("the jump list is not JSON: {e}"))?;
    let items = |key: &str| -> Result<Vec<Item>, String> {
        let Some(list) = doc.get(key) else { return Ok(Vec::new()) };
        let list = list.as_array().ok_or_else(|| format!("`{key}` must be a list"))?;
        let mut out = Vec::new();
        for entry in list.iter().take(MAX_ITEMS) {
            let title = entry.get("title").and_then(Value::as_str).ok_or("an entry has no `title`")?;
            if title.trim().is_empty() {
                return Err("an entry has an empty `title`".into());
            }
            let args = match entry.get("args") {
                Some(a) => a
                    .as_array()
                    .ok_or("`args` must be a list")?
                    .iter()
                    .map(|a| a.as_str().map(str::to_string).ok_or("an argument is not text"))
                    .collect::<Result<Vec<_>, _>>()?,
                None => Vec::new(),
            };
            let description = entry.get("description").and_then(Value::as_str).unwrap_or("").to_string();
            out.push(Item { title: title.to_string(), args, description });
        }
        Ok(out)
    };
    Ok(Model {
        tasks: items("tasks")?,
        recent_title: doc.get("recent_title").and_then(Value::as_str).unwrap_or("Recent notes").to_string(),
        recent: items("recent")?,
    })
}

/// One argument quoted the way `CommandLineToArgvW` (and the C runtime) reads it back: wrapped in
/// quotes when it has a space, tab or quote, with `"` escaped by `\` and the backslashes before it doubled.
pub fn quote_arg(arg: &str) -> String {
    if !arg.is_empty() && !arg.chars().any(|c| matches!(c, ' ' | '\t' | '\n' | '\x0b' | '"')) {
        return arg.to_string();
    }
    let mut out = String::from("\"");
    let mut backslashes = 0;
    for c in arg.chars() {
        match c {
            '\\' => backslashes += 1,
            '"' => {
                out.extend(std::iter::repeat('\\').take(backslashes * 2 + 1));
                out.push('"');
                backslashes = 0;
            }
            c => {
                out.extend(std::iter::repeat('\\').take(backslashes));
                out.push(c);
                backslashes = 0;
            }
        }
    }
    out.extend(std::iter::repeat('\\').take(backslashes * 2));
    out.push('"');
    out
}

pub fn command_line(args: &[String]) -> String {
    args.iter().map(|a| quote_arg(a)).collect::<Vec<_>>().join(" ")
}

/// What has to come before the program's own arguments to start it again, from the arguments this
/// process was started with (`argv[1..]`).
///
/// - Under `colibri run . -- --vault=X` the process is the project's runner and it was started as
///   `<runner> run . -- --vault=X`: everything up to and including the `--` is the prefix.
/// - `<runner> run .` (no program arguments): the prefix is `run .` and a `--` is added.
/// - A built executable of the program (no `run`): it takes the program's arguments directly, no prefix.
pub fn launch_prefix(argv: &[String]) -> Vec<String> {
    if let Some(i) = argv.iter().position(|a| a == "--") {
        return argv[..=i].to_vec();
    }
    if argv.first().map(String::as_str) == Some("run") {
        let mut prefix: Vec<String> = Vec::new();
        for a in argv {
            if a.starts_with("--") {
                break; // a flag of the program given without `--`
            }
            prefix.push(a.clone());
        }
        prefix.push("--".into());
        return prefix;
    }
    Vec::new()
}

pub fn entries(items: &[Item], prefix: &[String]) -> Vec<Entry> {
    items
        .iter()
        .map(|item| {
            let mut all: Vec<String> = prefix.to_vec();
            all.extend(item.args.iter().cloned());
            Entry { title: item.title.clone(), arguments: command_line(&all), description: item.description.clone() }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn s(list: &[&str]) -> Vec<String> {
        list.iter().map(|x| x.to_string()).collect()
    }

    #[test]
    fn quoting_follows_the_windows_rules() {
        assert_eq!(quote_arg("--new-note"), "--new-note");
        assert_eq!(quote_arg("a b"), "\"a b\"");
        assert_eq!(quote_arg(""), "\"\"");
        assert_eq!(quote_arg("--open=C:\\My Vault|Notes\\a.md"), "\"--open=C:\\My Vault|Notes\\a.md\"");
        assert_eq!(quote_arg("say \"hi\""), "\"say \\\"hi\\\"\"");
        assert_eq!(quote_arg("end\\ "), "\"end\\ \"");
        assert_eq!(quote_arg("C:\\dir with space\\"), "\"C:\\dir with space\\\\\"");
        assert_eq!(quote_arg("quote\\\"x y"), "\"quote\\\\\\\"x y\"");
    }

    #[test]
    fn prefix_from_the_start_arguments() {
        assert_eq!(launch_prefix(&s(&["run", ".", "--", "--vault=X"])), s(&["run", ".", "--"]));
        assert_eq!(launch_prefix(&s(&["run", "."])), s(&["run", ".", "--"]));
        assert_eq!(launch_prefix(&s(&["run", ".", "--vault=X"])), s(&["run", ".", "--"]));
        assert_eq!(launch_prefix(&s(&["--vault=X"])), Vec::<String>::new());
        assert_eq!(launch_prefix(&[]), Vec::<String>::new());
    }

    #[test]
    fn model_and_entries() {
        let m = parse_model(
            r#"{"tasks":[{"title":"New note","args":["--new-note"],"description":"Create a note"},{"title":"Quick capture","args":["--capture"]}],
                "recent_title":"Recent notes","recent":[{"title":"Plan","args":["--open=C:\\V|Plan.md"]}]}"#,
        )
        .unwrap();
        assert_eq!(m.tasks.len(), 2);
        assert_eq!(m.recent_title, "Recent notes");
        let e = entries(&m.recent, &s(&["run", ".", "--"]));
        assert_eq!(e[0].arguments, "run . -- --open=C:\\V|Plan.md");
        let t = entries(&m.tasks, &[]);
        assert_eq!(t[1].arguments, "--capture");
        assert_eq!(t[0].description, "Create a note");
    }

    #[test]
    fn bad_models_are_errors() {
        assert!(parse_model("nope").is_err());
        assert!(parse_model(r#"{"tasks":[{"args":[]}]}"#).is_err());
        assert!(parse_model(r#"{"tasks":[{"title":" "}]}"#).is_err());
        assert!(parse_model(r#"{"tasks":[{"title":"a","args":[1]}]}"#).is_err());
        assert!(parse_model(r#"{"tasks":5}"#).is_err());
        assert_eq!(parse_model("{}").unwrap(), Model { tasks: vec![], recent_title: "Recent notes".into(), recent: vec![] });
    }
}
