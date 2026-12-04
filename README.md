# <sup><img src="assets/icon-96.png" width="48" height="48" align="middle" alt="Home Assistant Tweaks" /></sup> Home Assistant Tweaks

Small, useful tweaks that make Home Assistant easier and more enjoyable to use. A growing collection of frontend improvements, new interactions, and little features that make a difference in everyday use.

This is a community project and anyone can submit a tweak. There are only a few so far, with many more to come. See [Contributing](CONTRIBUTING.md) to add yours.

Press **`T`** anywhere in Home Assistant to open settings. Every toggle applies right away. No YAML edits, no page reload, no server restart.

![Home Assistant Tweaks settings menu: press T to search and toggle tweaks live](assets/settings-menu.gif)

*[Watch the full tour video](https://cdn.jsdelivr.net/gh/saihgupr/HomeAssistantTweaks@main/assets/ha-tweaks-tour-v1.18.19.mp4) · [Documentation & Wiki](https://github.com/saihgupr/HomeAssistantTweaks/wiki/Home)*

---

## What's new in 1.22.22

- **Your names back on cards.** Home Assistant 2026.11 builds card titles from parts, so an entity you renamed shows as the device name plus your name: "Extra Speaker Desk Speaker" for an entity called "Desk Speaker". The new **Card names: use the name you set** switch drops the device prefix and shows the name you typed. Cards with a name of their own are left alone.
- **A star for what's new.** Rows added in the current or previous release carry a small yellow star, so recent additions stand out in settings (`T`).
- **Better filters.** Settings now has **New**, **On**, and **Off** filters beside **All** and **Tweaks**, so you can jump straight to recent additions, what is running, or what is switched off.
- **Straight rows.** Every settings row is the same height with its switch on the title line, so the toggles line up in one clean column however long the description runs.
- **One card per tweak.** Each tweak now sits in its own card with the switch at the top right and its sub-items kept inside, so the settings list reads as separate items instead of one long slab.

---

## Highlights

### Recover earlier versions of automations and scripts
[Home Assistant Version Control](https://github.com/saihgupr/HomeAssistantVersionControl) snapshots your config files to Git each time they change. With it installed, the automation and script editors gain version navigation: step back through earlier versions of the one you are editing, preview any version in the editor or as YAML, and bring it back by saving.

![Stepping back through earlier saves in the automation editor](assets/version-history.gif)

**On Docker.** Home Assistant Container has no Supervisor to discover the add-on. Open settings by pressing `T` anywhere in Home Assistant (or run `HATweaks.openSettings()` in the browser console), type `version` in the search box, click the blue **Docker users** link under **Version history in editors**, enter the address, such as `http://192.168.1.5:8099`, and press Enter. On Home Assistant OS you can leave the link alone. Version Control has to allowlist the Home Assistant origin (`HAVC_ALLOWED_ORIGINS`), and if Home Assistant is served over HTTPS that URL has to be HTTPS too. Browsing history works for every user: non-admins can step through versions and preview them in the editor, but restoring is admin-only.

### Collapsed editor by default
Instead of one long scrolling page, automations open with all blocks collapsed. A toolbar button collapses or expands everything at once for the whole editor.

![Automation editor opening with collapsed rows, then expanding one row with the toolbar button](assets/collapse-editor.gif)

### Inline title renaming
Click the title in the editor header and rename it there. Press Enter or click outside to save.

![Clicking the automation title in the editor header and renaming it inline](assets/inline-rename.gif)

### Instant card hold actions
Right-click any dashboard card, badge, or tile to trigger its hold action at once, without the usual press-and-hold wait. Left-clicks work as before.

![Right-clicking a dashboard card to trigger its hold action immediately](assets/hold-action.gif)

### Escape leaves dashboard edit mode
While editing a dashboard, press `Esc` to leave edit mode, the same as clicking **Done**. Open dialogs, dropdown and tweak menus, and text fields keep Escape for themselves, so closing the card editor does not also drop you out of editing.

### Drag-to-reorder sidebar
Drag sidebar items into the order you want. The order saves to Home Assistant's own sidebar storage, so it syncs per user across desktop and mobile.

![Dragging a sidebar item to a new position](assets/sidebar-drag.gif)

### Mushroom chips that wait (`for:`)
Give a chip a `for:` duration and it stays hidden until the entity state has lasted that long. No template math or helper sensors needed.

![Mushroom chips waiting for state duration](assets/mushroom-chips.gif)

### Context menus where you right-click
Right-click (or long-press in the Companion App) an automation or script to open Edit or Delete. Works on dashboards, in configuration tables, in quick search, and inside the entity's own popup.

![Right-click menu open on an automation row showing Edit and Delete](assets/context-menu.gif)

### Context menu in the entity popup
Open an automation or script's popup and right-click (or long-press) it to get Edit or Delete without leaving the page. On the popup's first page the left arrow deletes and the right arrow opens the editor; its Settings, History, Details and Related pages keep their keys. It uses the same settings toggle as the dashboard, table, and search menus.

### Context menu in quick search
Press `E` (or `Ctrl+K`) and right-click an automation or script result to edit or delete it without leaving the search. With a result highlighted, the left arrow deletes and the right arrow edits. Dismissing the menu, or the delete confirmation, keeps the results open. It uses the same settings toggle as the dashboard and table menus.

### Copy, cut, or duplicate editor rows
Right-click any trigger, condition, or action row inside the editor to copy, cut, or duplicate it.

![Right-click menu on an editor row showing Duplicate, Copy, Cut, and more](assets/editor-row-menu.gif)

---

## New Additions

<table>
<tr>
<td width="75%" valign="top"><strong>Quick search context menu</strong><br><small>Right-click (or long-press) an automation or script in quick search (<code>E</code> / <code>Ctrl+K</code>) to Edit or Delete it without leaving the results. Dismissing the menu keeps the search open. It uses the same settings toggle as the dashboard and table menus.</small></td>
<td width="25%" valign="top"><a href="assets/search-right-click.png"><img src="assets/search-right-click.png" width="220" alt="Right-click menu on a quick search result showing Edit and Delete" /></a></td>
</tr>
</table>

<table>
<tr>
<td width="75%" valign="top"><strong>Optional Marketplace sidebar item</strong><br><small>Adds a direct link to the Home Assistant Marketplace in the sidebar for admin users. No <code>panel_custom</code> configuration or restart needed. It can be reordered or hidden at any time.</small></td>
<td width="25%" valign="top"><a href="assets/marketplace-sidebar.png"><img src="assets/marketplace-sidebar.png" width="220" alt="Sidebar with the Marketplace entry highlighted" /></a></td>
</tr>
</table>

<table>
<tr>
<td width="75%" valign="top"><strong>Dashboard empty-space menu</strong><br><small>Right-click (or long-press) empty space on a dashboard to open a short menu with New Automation and New Script. Each item can be switched on or off in settings.</small></td>
<td width="25%" valign="top"><a href="assets/empty-space-menu.png"><img src="assets/empty-space-menu.png" width="220" alt="Right-click menu on empty dashboard space showing New Automation and New Script" /></a></td>
</tr>
</table>

---

## Installation

### Quick Start (Marketplace)

1. Open the repository directly in Home Assistant:

   [![Open your Home Assistant instance and open a repository inside the Home Assistant Community Store.](https://my.home-assistant.io/badges/hacs_repository.svg)](https://my.home-assistant.io/redirect/hacs_repository/?owner=saihgupr&repository=HomeAssistantTweaks&category=plugin)

   Or add it by hand: in Home Assistant go to **Settings → Marketplace → Add from link** (on older versions: **Marketplace → Custom repositories**) with category **Plugin**, and enter:
   ```text
   https://github.com/saihgupr/HomeAssistantTweaks
   ```
2. Install **Home Assistant Tweaks**.
3. Add the loader to `configuration.yaml`. The Marketplace already registers `ha-tweaks.js` as a dashboard resource, so dashboards work without this step. The loader is what makes the tweaks run on Settings, Developer Tools, and other non-dashboard pages too:
   ```yaml
   frontend:
     extra_module_url:
       - /local/community/HomeAssistantTweaks/ha-tweaks-loader.js
   ```
   On a pre-2026.11 HACS install, keep using `/hacsfiles/HomeAssistantTweaks/ha-tweaks-loader.js`.
4. Restart Home Assistant once. Reload your browser page and press **`T`** to choose your tweaks.

<details>
<summary><b>Manual Installation</b></summary>

1. Download [`ha-tweaks.js`](ha-tweaks.js) and [`ha-tweaks-loader.js`](ha-tweaks-loader.js).
2. Place both files in your `<config>/www/` directory.
3. Add the loader reference to `configuration.yaml`:
   ```yaml
   frontend:
     extra_module_url:
       - /local/ha-tweaks-loader.js
   ```
4. Restart Home Assistant once and reload the page. Press **`T`** to open settings.

*Upgrading from v1.8.2 or earlier (formerly HA Mods): the script file was consolidated to `ha-tweaks.js`. Update your `extra_module_url` line to the loader path above; previously saved preferences transfer automatically.*

</details>

<details>
<summary><b>Updating & Verifying</b></summary>

### Updates
Update the plugin in Marketplace, then reload the page. The loader checks the asset ETag, so a normal reload usually picks up the new version without restarting Home Assistant.

If the console still shows the old version, the browser kept a cached copy. Hard-reload the page (`Ctrl+F5` or `Cmd+Shift+R`) or clear the site's cached data, then reload again. In the Companion App, force-close and reopen the app.

### Verification
Open your browser developer console (`F12` or `Cmd+Option+I`) and look for:
```text
[HA Tweaks v1.19.0] Initialized
```
Typing `HATweaks.version` in the console returns the active version string.

</details>

---

## How It Works & Safety

- **No dependencies, no network calls.** One small file. Nothing is sent anywhere.
- **Browser only.** It changes the pages you see. It never edits YAML files, automations, entities, or stored data.
- **Isolated tweaks.** Each tweak stands alone. If a Home Assistant update breaks one, that one stops and the rest keep working.
- **Opt in.** Fresh installs start with everything off. Turn on only what you want. Turn everything off to get stock Home Assistant back.
- **Sync per user.** Toggles are stored in Home Assistant user data with a local cache, so they follow you between desktop and the Companion App.

---

## Disable or Remove

- **To temporarily disable:** Press **`T`** and turn off individual switches (or toggle all off to return to stock).
- **To uninstall:** Remove the plugin from Marketplace, remove the `extra_module_url` line from `configuration.yaml`, and restart Home Assistant once.

---

## FAQ

**Does this work in the Home Assistant Companion App?**  
Yes. Right-clicks become long-presses, and sidebar items drag with touch and hold. On devices without a physical keyboard, run `HATweaks.openSettings()` in a console to open settings.

**Does this cause frontend lag or drain battery?**  
No. There is no polling. Menus and drags answer to events, and editor folding runs once when the editor opens.

**Why does an automation say "No UI ID"?**  
That automation is defined in YAML without an `id:`. Home Assistant needs an `id:` to open it in the visual editor, so add one to the YAML.

---

## Contributing

This is a community project. To submit a tweak, follow [CONTRIBUTING.md](CONTRIBUTING.md): fork the repository, add your tweak to `ha-tweaks.js`, verify with `node --check ha-tweaks.js`, and open a Pull Request targeting `develop`.

---

## Related Projects

- [Home Assistant Version Control](https://github.com/saihgupr/HomeAssistantVersionControl) - Automated snapshot history and restore engine for automations, scripts, and views (powers the version history tweak).
- [Home Assistant Time Machine](https://github.com/saihgupr/HomeAssistantTimeMachine) - Browse historical backups and restore individual files, views, and packages.

---

## Support & Feedback

If you encounter any issues, bugs, or have feature requests, please [open an issue on GitHub](https://github.com/saihgupr/HomeAssistantTweaks/issues).

Home Assistant Tweaks is open-source and free. If you find it useful, consider giving it a star on GitHub or making a donation to support development!

[![ko-fi](https://ko-fi.com/img/githubbutton_sm.svg)](https://ko-fi.com/saihgupr)
