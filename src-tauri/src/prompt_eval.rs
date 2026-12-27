//! Local response checks. Never log or store replies, recipes, or imported text.
use anvil_core::prompt_eval::{self, Case, Recipe, Report, Request};

#[tauri::command]
pub fn prompt_evaluate(req: Request) -> anvil_core::Result<Report> {
    prompt_eval::evaluate(&req)
}

#[tauri::command]
pub fn prompt_recipe_parse(text: String) -> anvil_core::Result<Recipe> {
    prompt_eval::parse_recipe(&text)
}

#[tauri::command]
pub fn prompt_cases_parse(text: String) -> anvil_core::Result<Vec<Case>> {
    prompt_eval::parse_cases(&text)
}
