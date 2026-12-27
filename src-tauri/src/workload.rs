//! Offline arithmetic for the desktop simulator. No job or server is created.
use anvil_core::workload::{Plan, Workload};

#[tauri::command]
pub fn workload_plan(req: Workload) -> anvil_core::Result<Plan> {
    anvil_core::workload::plan(&req)
}
