use tauri::AppHandle;
pub fn install(app: &AppHandle, chinese: bool) -> tauri::Result<()> {
    let l = |en: &'static str, zh: &'static str| if chinese { zh } else { en };
    use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};
    let app_menu = Submenu::with_items(
        app,
        "Eupalinos",
        true,
        &[
            &PredefinedMenuItem::about(app, Some(l("About Eupalinos", "關於 Eupalinos")), None)?,
            &MenuItem::with_id(
                app,
                "check-updates",
                l("Check for Updates…", "檢查更新⋯"),
                true,
                None::<&str>,
            )?,
            &MenuItem::with_id(
                app,
                "preferences",
                l("Settings…", "設定⋯"),
                true,
                Some("CmdOrCtrl+,"),
            )?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::hide(app, None)?,
            &PredefinedMenuItem::quit(app, None)?,
        ],
    )?;
    let file = Submenu::new(app, l("Workspace", "工作區"), true)?;
    for (id, label, key) in [
        ("create", l("New Workspace…", "建立工作區⋯"), "CmdOrCtrl+N"),
        ("newchat", l("New Chat", "新增聊天"), "CmdOrCtrl+T"),
        (
            "search",
            l("Search Workspaces…", "搜尋工作區⋯"),
            "CmdOrCtrl+K",
        ),
        ("run", l("Run Action", "執行專案指令"), "CmdOrCtrl+R"),
    ] {
        file.append(&MenuItem::with_id(app, id, label, true, Some(key))?)?;
    }
    let edit = Submenu::with_items(
        app,
        l("Edit", "編輯"),
        true,
        &[
            &MenuItem::with_id(
                app,
                "edit-undo",
                l("Undo", "還原"),
                true,
                Some("CmdOrCtrl+Z"),
            )?,
            &MenuItem::with_id(
                app,
                "edit-redo",
                l("Redo", "重做"),
                true,
                Some("CmdOrCtrl+Shift+Z"),
            )?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::cut(app, Some(l("Cut", "剪下")))?,
            &PredefinedMenuItem::copy(app, Some(l("Copy", "拷貝")))?,
            &PredefinedMenuItem::paste(app, Some(l("Paste", "貼上")))?,
            &PredefinedMenuItem::select_all(app, Some(l("Select All", "全選")))?,
        ],
    )?;
    let view = Submenu::new(app, l("View", "顯示方式"), true)?;
    for (id, name, key) in [
        ("zoom-out", l("Zoom Out", "縮小"), "CmdOrCtrl+-"),
        ("zoom-in", l("Zoom In", "放大"), "CmdOrCtrl+="),
        ("zoom-reset", l("Actual Size", "原始大小"), "CmdOrCtrl+0"),
    ] {
        view.append(&MenuItem::with_id(app, id, name, true, Some(key))?)?;
    }
    let window = Submenu::with_items(
        app,
        l("Window", "視窗"),
        true,
        &[
            &PredefinedMenuItem::minimize(app, Some(l("Minimize", "縮到最小")))?,
            &PredefinedMenuItem::maximize(app, Some(l("Zoom", "縮放視窗")))?,
            &PredefinedMenuItem::close_window(app, Some(l("Close Window", "關閉視窗")))?,
        ],
    )?;
    app.set_menu(Menu::with_items(
        app,
        &[&app_menu, &file, &edit, &view, &window],
    )?)?;
    Ok(())
}
