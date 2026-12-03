//! Vendor checklists become one Tokage list: not started, in progress, completed.
//! Skipped and failed stay visible when a CLI reports them.

use serde_json::Value;
use tokage_core::{TodoItem, TodoStatus};

pub fn is_claude_checklist(name: &str) -> bool {
    matches!(name, "TodoWrite" | "TaskCreate" | "TaskUpdate")
}

pub fn apply_claude_checklist(name: &str, input: &Value, list: &mut Vec<TodoItem>) {
    match name {
        "TodoWrite" => {
            if let Some(items) = entries(input.get("todos")) {
                *list = items;
            }
        }
        "TaskCreate" => {
            let Some(text) = text_of(input) else { return };
            let id = id_of(input).unwrap_or_else(|| format!("task-{}", list.len() + 1));
            list.retain(|item| item.id != id);
            list.push(TodoItem { id, text, status: TodoStatus::Pending });
        }
        "TaskUpdate" => {
            let Some(id) = id_of(input) else { return };
            let raw = input.get("status").and_then(|value| value.as_str()).unwrap_or("");
            if raw.eq_ignore_ascii_case("deleted") {
                list.retain(|item| item.id != id);
                return;
            }
            let status = todo_status(raw);
            let text = text_of(input);
            if let Some(item) = list.iter_mut().find(|item| item.id == id) {
                if let Some(status) = status {
                    item.status = status;
                }
                if let Some(text) = text {
                    item.text = text;
                }
            } else if let (Some(status), Some(text)) = (status, text) {
                list.push(TodoItem { id, text, status });
            }
        }
        _ => {}
    }
}

/// Confirmed list from Claude's `tool_use_result`, when the CLI sends one.
pub fn claude_result_todos(result: &Value) -> Option<Vec<TodoItem>> {
    entries(result.get("newTodos").or_else(|| result.get("todos")))
}

pub fn cursor_todo_tool(name: &str) -> bool {
    name.to_ascii_lowercase().contains("todo")
}

/// `merge: true` updates matching ids. Otherwise the call replaces the list.
pub fn apply_cursor_todos(args: &Value, list: &mut Vec<TodoItem>) -> bool {
    let Some(incoming) = entries(args.get("todos").or_else(|| args.get("plan"))) else {
        return false;
    };
    if args.get("merge").and_then(|value| value.as_bool()).unwrap_or(false) {
        for item in incoming {
            if let Some(existing) = list.iter_mut().find(|entry| entry.id == item.id) {
                *existing = item;
            } else {
                list.push(item);
            }
        }
    } else {
        *list = incoming;
    }
    true
}

pub fn is_codex_plan_item(item: &Value) -> bool {
    let kind = item.get("type").and_then(|value| value.as_str()).unwrap_or("");
    let tool = item
        .get("tool")
        .or_else(|| item.get("name"))
        .and_then(|value| value.as_str())
        .unwrap_or("");
    matches!(kind, "todo_list" | "todo" | "todoList")
        || tool.eq_ignore_ascii_case("update_plan")
        || (kind == "plan"
            && (item.get("items").and_then(|value| value.as_array()).is_some()
                || item.get("plan").and_then(|value| value.as_array()).is_some()))
}

pub fn todos_from_codex_item(item: &Value) -> Option<Vec<TodoItem>> {
    if !is_codex_plan_item(item) {
        return None;
    }
    if let Some(items) = entries(item.get("items").or_else(|| item.get("plan"))) {
        return Some(items);
    }
    let args = item.get("arguments").or_else(|| item.get("input"))?;
    if let Some(items) = entries(args.get("plan").or_else(|| args.get("items"))) {
        return Some(items);
    }
    let parsed: Value = serde_json::from_str(args.as_str()?).ok()?;
    entries(parsed.get("plan").or_else(|| parsed.get("items")))
}

pub fn is_update_steps(update: &Value) -> bool {
    let title = update.get("title").and_then(|value| value.as_str()).unwrap_or("");
    let name = update
        .get("toolName")
        .or_else(|| update.get("name"))
        .and_then(|value| value.as_str())
        .unwrap_or("");
    format!("{title} {name}").to_ascii_lowercase().contains("update_steps")
}

pub fn steps_input(update: &Value) -> Option<Value> {
    update
        .get("rawInput")
        .filter(|value| value.get("steps").is_some())
        .or_else(|| update.get("input").filter(|value| value.get("steps").is_some()))
        .cloned()
}

pub fn todos_from_steps(input: &Value) -> Option<Vec<TodoItem>> {
    entries(input.get("steps"))
}

fn todo_status(raw: &str) -> Option<TodoStatus> {
    match raw.trim().to_ascii_lowercase().replace('-', "_").as_str() {
        "pending" | "not_started" | "todo" | "open" => Some(TodoStatus::Pending),
        "in_progress" | "running" | "active" => Some(TodoStatus::InProgress),
        "completed" | "complete" | "done" => Some(TodoStatus::Completed),
        "skipped" | "cancelled" | "canceled" => Some(TodoStatus::Skipped),
        "failed" | "error" => Some(TodoStatus::Failed),
        _ => None,
    }
}

fn entries(value: Option<&Value>) -> Option<Vec<TodoItem>> {
    let rows = value?.as_array()?;
    let items = rows
        .iter()
        .enumerate()
        .filter_map(|(index, entry)| entry_item(entry, index))
        .collect::<Vec<_>>();
    Some(items)
}

fn entry_item(entry: &Value, index: usize) -> Option<TodoItem> {
    if let Some(text) = entry.as_str().map(str::trim).filter(|text| !text.is_empty()) {
        return Some(TodoItem {
            id: format!("{}", index + 1),
            text: text.into(),
            status: TodoStatus::Pending,
        });
    }
    if entry
        .get("status")
        .and_then(|value| value.as_str())
        .is_some_and(|status| status.eq_ignore_ascii_case("deleted"))
    {
        return None;
    }
    let text = text_of(entry)?;
    let status = entry
        .get("status")
        .and_then(|value| value.as_str())
        .and_then(todo_status)
        .or_else(|| {
            entry.get("completed").and_then(|value| value.as_bool()).map(|done| {
                if done { TodoStatus::Completed } else { TodoStatus::Pending }
            })
        })
        .unwrap_or(TodoStatus::Pending);
    let id = id_of(entry).unwrap_or_else(|| format!("{}", index + 1));
    Some(TodoItem { id, text, status })
}

fn text_of(entry: &Value) -> Option<String> {
    ["content", "subject", "text", "step", "title", "activeForm"]
        .into_iter()
        .find_map(|key| {
            entry
                .get(key)
                .and_then(|value| value.as_str())
                .map(str::trim)
                .filter(|text| !text.is_empty())
                .map(str::to_string)
        })
}

fn id_of(entry: &Value) -> Option<String> {
    ["id", "taskId", "task_id"].into_iter().find_map(|key| {
        let value = entry.get(key)?;
        value
            .as_str()
            .map(str::to_string)
            .or_else(|| value.as_i64().map(|number| number.to_string()))
            .or_else(|| value.as_u64().map(|number| number.to_string()))
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn claude_todo_write_replaces_and_task_update_advances_one_row() {
        let mut list = Vec::new();
        apply_claude_checklist(
            "TodoWrite",
            &json!({"todos": [
                {"content": "Read the file", "status": "completed", "activeForm": "Reading"},
                {"content": "Edit the parser", "status": "in_progress"},
                {"content": "Run tests", "status": "pending"}
            ]}),
            &mut list,
        );
        assert_eq!(list.len(), 3);
        assert_eq!(list[1].status, TodoStatus::InProgress);
        apply_claude_checklist(
            "TaskUpdate",
            &json!({"taskId": list[1].id, "status": "completed"}),
            &mut list,
        );
        assert_eq!(list[1].status, TodoStatus::Completed);
        apply_claude_checklist("TaskUpdate", &json!({"taskId": list[2].id, "status": "deleted"}), &mut list);
        assert_eq!(list.len(), 2);
    }

    #[test]
    fn antigravity_steps_and_codex_plan_share_the_three_states() {
        let steps = todos_from_steps(&json!({"steps": [
            {"title": "Inspect", "status": "done"},
            {"title": "Patch", "status": "in_progress"},
            {"title": "Skip notes", "status": "skipped"},
            {"title": "Verify", "status": "pending"}
        ]})).unwrap();
        assert_eq!(
            steps.iter().map(|item| item.status).collect::<Vec<_>>(),
            [TodoStatus::Completed, TodoStatus::InProgress, TodoStatus::Skipped, TodoStatus::Pending]
        );
        let plan = todos_from_codex_item(&json!({
            "type": "function_call",
            "name": "update_plan",
            "arguments": "{\"plan\":[{\"step\":\"Inspect\",\"status\":\"completed\"},{\"step\":\"Patch\",\"status\":\"in_progress\"}]}"
        }))
        .unwrap();
        assert_eq!(plan[0].text, "Inspect");
        assert_eq!(plan[1].status, TodoStatus::InProgress);
    }

    #[test]
    fn cursor_merge_updates_one_row_and_keeps_the_rest() {
        let mut list = Vec::new();
        assert!(apply_cursor_todos(
            &json!({"merge": false, "todos": [
                {"id": "1", "content": "Scaffold", "status": "completed"},
                {"id": "2", "content": "Auth", "status": "pending"}
            ]}),
            &mut list,
        ));
        assert!(apply_cursor_todos(
            &json!({"merge": true, "todos": [{"id": "2", "content": "Auth", "status": "in_progress"}]}),
            &mut list,
        ));
        assert_eq!(list.len(), 2);
        assert_eq!(list[1].status, TodoStatus::InProgress);
    }
}
