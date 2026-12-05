//! Windows-only integration: the AppUserModelID, the dark title bar, the accent colour and the
//! taskbar jump list. Everything here is behind `cfg(windows)` (see lib.rs); the pure parts (the
//! entries, the command line) are in `jumplist.rs` and `accent.rs`.

use std::ffi::c_void;

use windows::core::{w, Interface, HSTRING};
use windows::Win32::Foundation::{HWND, PROPERTYKEY};
use windows::Win32::Graphics::Dwm::{DwmSetWindowAttribute, DWMWA_USE_IMMERSIVE_DARK_MODE, DWMWINDOWATTRIBUTE};
use windows::Win32::Storage::EnhancedStorage::PKEY_Title;
use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED};
use windows::Win32::System::Registry::{RegGetValueW, HKEY_CURRENT_USER, RRF_RT_REG_DWORD};
use windows::Win32::UI::Shell::Common::{IObjectArray, IObjectCollection};
use windows::Win32::UI::Shell::PropertiesSystem::IPropertyStore;
use windows::Win32::UI::Shell::{
    DestinationList, EnumerableObjectCollection, ICustomDestinationList, IShellLinkW, SetCurrentProcessExplicitAppUserModelID, ShellLink,
};
use windows::Win32::UI::WindowsAndMessaging::{SetWindowPos, SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER};

use crate::jumplist::Entry;

/// The identity of the app for the taskbar: jump list, grouping and pinning belong to it. It is set
/// for the process, so it holds also when Quartz is started by `colibri run` and not by its own exe.
pub const APP_USER_MODEL_ID: &str = "Santiago.Quartz";

pub fn set_app_user_model_id() -> Result<(), String> {
    unsafe { SetCurrentProcessExplicitAppUserModelID(&HSTRING::from(APP_USER_MODEL_ID)) }.map_err(|e| format!("cannot set the AppUserModelID: {e}"))
}

/// Makes the native title bar (and the frame) dark or light. `hwnd` is the window handle tao gives.
/// Windows 10 before 20H1 knew the attribute as 19; both are tried.
pub fn set_dark_title(hwnd: isize, dark: bool) {
    let hwnd = HWND(hwnd as *mut c_void);
    let value: i32 = dark.into();
    let size = std::mem::size_of::<i32>() as u32;
    unsafe {
        let attribute = &value as *const i32 as *const c_void;
        if DwmSetWindowAttribute(hwnd, DWMWA_USE_IMMERSIVE_DARK_MODE, attribute, size).is_err() {
            let _ = DwmSetWindowAttribute(hwnd, DWMWINDOWATTRIBUTE(19), attribute, size);
        }
        // The frame is only repainted after a nudge.
        let _ = SetWindowPos(hwnd, None, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED);
    }
}

/// The accent colour the user picked in Settings > Personalization > Colors, as the registry holds it
/// (`0xAABBGGRR`), or none when it cannot be read.
pub fn accent_abgr() -> Option<u32> {
    let mut data: u32 = 0;
    let mut size = std::mem::size_of::<u32>() as u32;
    let status = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            w!("SOFTWARE\\Microsoft\\Windows\\DWM"),
            w!("AccentColor"),
            RRF_RT_REG_DWORD,
            None,
            Some(&mut data as *mut u32 as *mut c_void),
            Some(&mut size),
        )
    };
    status.is_ok().then_some(data)
}

/// Whether Windows is set to light for apps (Settings > Personalization > Colors > "Choose your default
/// app mode"), or none when it cannot be read (then the page uses `prefers-color-scheme`).
pub fn apps_use_light_theme() -> Option<bool> {
    let mut data: u32 = 0;
    let mut size = std::mem::size_of::<u32>() as u32;
    let status = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            w!("SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize"),
            w!("AppsUseLightTheme"),
            RRF_RT_REG_DWORD,
            None,
            Some(&mut data as *mut u32 as *mut c_void),
            Some(&mut size),
        )
    };
    status.is_ok().then_some(data != 0)
}

/// Replaces the jump list: `tasks` as the Tasks section, `recent` as a custom category. `launcher` is
/// the program the entries start (this process's exe), `workdir` the folder they start in and `icon` an
/// `.ico` (or the exe) for the entries. Runs on the calling thread, which gets its own COM apartment.
pub fn set_jump_list(launcher: &str, workdir: &str, icon: &str, tasks: &[Entry], recent_title: &str, recent: &[Entry]) -> Result<(), String> {
    struct Com(bool);
    impl Drop for Com {
        fn drop(&mut self) {
            if self.0 {
                unsafe { CoUninitialize() };
            }
        }
    }
    // S_FALSE (already initialised) also needs the matching CoUninitialize; only a failure does not.
    let _com = Com(unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) }.is_ok());
    let e = |what: &str| {
        let what = what.to_string();
        move |err: windows::core::Error| format!("{what}: {err}")
    };

    unsafe {
        let list: ICustomDestinationList = CoCreateInstance(&DestinationList, None, CLSCTX_INPROC_SERVER).map_err(e("jump list"))?;
        list.SetAppID(&HSTRING::from(APP_USER_MODEL_ID)).map_err(e("jump list app id"))?;
        let mut min_slots = 0u32;
        let _removed: IObjectArray = list.BeginList(&mut min_slots).map_err(e("begin list"))?;

        if !recent.is_empty() {
            let items = collection(launcher, workdir, icon, recent)?;
            // A category the user removed an item from may be refused; the tasks must still go in.
            let _ = list.AppendCategory(&HSTRING::from(recent_title), &items.cast::<IObjectArray>().map_err(e("category"))?);
        }
        if !tasks.is_empty() {
            let items = collection(launcher, workdir, icon, tasks)?;
            list.AddUserTasks(&items.cast::<IObjectArray>().map_err(e("tasks"))?).map_err(e("add tasks"))?;
        }
        list.CommitList().map_err(e("commit list"))?;
    }
    Ok(())
}

unsafe fn collection(launcher: &str, workdir: &str, icon: &str, entries: &[Entry]) -> Result<IObjectCollection, String> {
    let collection: IObjectCollection =
        unsafe { CoCreateInstance(&EnumerableObjectCollection, None, CLSCTX_INPROC_SERVER) }.map_err(|e| format!("collection: {e}"))?;
    for entry in entries {
        let link = unsafe { shell_link(launcher, workdir, icon, entry) }?;
        unsafe { collection.AddObject(&link) }.map_err(|e| format!("add entry: {e}"))?;
    }
    Ok(collection)
}

unsafe fn shell_link(launcher: &str, workdir: &str, icon: &str, entry: &Entry) -> Result<IShellLinkW, String> {
    let err = |what: &'static str| move |e: windows::core::Error| format!("{what}: {e}");
    unsafe {
        let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER).map_err(err("shell link"))?;
        link.SetPath(&HSTRING::from(launcher)).map_err(err("link path"))?;
        link.SetArguments(&HSTRING::from(entry.arguments.as_str())).map_err(err("link arguments"))?;
        if !workdir.is_empty() {
            link.SetWorkingDirectory(&HSTRING::from(workdir)).map_err(err("link folder"))?;
        }
        if !icon.is_empty() {
            link.SetIconLocation(&HSTRING::from(icon), 0).map_err(err("link icon"))?;
        }
        if !entry.description.is_empty() {
            link.SetDescription(&HSTRING::from(entry.description.as_str())).map_err(err("link description"))?;
        }
        // The title of a jump-list entry is a property of the link, not a field of IShellLink.
        let store: IPropertyStore = link.cast().map_err(err("link properties"))?;
        let title = windows::Win32::System::Com::StructuredStorage::PROPVARIANT::from(entry.title.as_str());
        let key: PROPERTYKEY = PKEY_Title;
        store.SetValue(&key, &title).map_err(err("link title"))?;
        store.Commit().map_err(err("link title"))?;
        Ok(link)
    }
}
