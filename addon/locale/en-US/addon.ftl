startup-begin = Addon is loading
startup-finish = Addon is ready

prefs-title = Banyan

styles-import-picker-title = Import Style
styles-import-picker-filter-style = Style (*.js)
styles-import-picker-filter-any = Any File
styles-migration-title = Update Banyan Style Scripts
styles-migration-message =
    Banyan no longer reads the old declarations in these scripts. Some features may be missing, or the styles may fail to load.

    { $files }

    Use the new declarations at the top level of each script. Update the fields and types as shown in sections 2, 3 and 5 of the Banyan style tutorial.

    { $changes }

    If someone else wrote the style, ask the author for an updated version.
styles-migration-more = See the Error Console for { $count } more.
styles-migration-open = Open Style Tutorial
styles-migration-later = Later
styles-import-overwrite-confirm = File { $filename } exists. Overwrite?
styles-overwrite-title = Overwrite Style
styles-delete-title = Delete Style
styles-delete-confirm = { $count ->
    [one] Delete the style "{ $title }"? This cannot be undone.
   *[other] Delete { $count } styles, including "{ $title }"? This cannot be undone.
}
styles-id-overwrite-confirm = The ID of the style "{ $aTitle }" conflicts with the existing style "{ $bTitle }". Overwrite?
styles-filename-overwrite-confirm = File "{ $filename }" exists. Overwrite?

inaccessible-items-title = Inaccessible Items Detected
inaccessible-items-intro = Some items in this document are not accessible:
inaccessible-items-count-cross-library = { $count } item(s) from another user's personal library
inaccessible-items-count-deleted = { $count } item(s) have been deleted
inaccessible-items-count-unknown-group = { $count } item(s) from inaccessible group libraries
inaccessible-items-count-invalid-uri = { $count } item(s) have an invalid URI
inaccessible-items-reason-heading = This typically happens when:
inaccessible-items-reason-shared = A document was created using personal library items and shared with others
inaccessible-items-reason-deleted = Items were deleted after being cited
inaccessible-items-reason-group-access = Group library access was revoked
inaccessible-items-solution-heading = Recommended solutions:
inaccessible-items-solution-group = For collaboration: Create a shared Group library and use items from there
inaccessible-items-solution-group-link = See: https://www.zotero.org/support/groups
inaccessible-items-solution-import = For personal use: Import these items to your library (click "Import Items")
inaccessible-items-solution-deleted = Deleted items: insert the citation again from your library, or keep generating it from the cached data
inaccessible-items-solution-unknown-group = Inaccessible groups: ask the group owner to restore your access, or switch to items you can access
inaccessible-items-solution-ignore = Ignore: Continue without syncing these items (items will use cached data)
inaccessible-items-action-heading = What would you like to do?
inaccessible-items-button-import = Import Items
inaccessible-items-button-ignore = Ignore
inaccessible-items-button-cancel = Cancel

inaccessible-items-desc-deleted = The item has been deleted from the library
inaccessible-items-desc-cross-library = The item is from another user's personal library
inaccessible-items-desc-unknown-group = The item is from a group library you don't have access to
inaccessible-items-desc-invalid-uri = The item URI format is invalid

server-origin-auth-intro = { $clientName } is requesting access to Banyan's local endpoints.
server-origin-auth-origin = Origin: { $origin }
server-origin-auth-prompt = Allow this website to use Banyan’s local API? It can request citations and item data and open dialogs. Adding document items to your library still requires confirmation in Zotero. Banyan remembers this website. You can revoke access under External connections in settings.
server-native-auth-prompt = Allow the local app identifying itself as “{ $clientName }” to use Banyan’s local API?

  It can request citations and item data and open dialogs. Adding document items to your library still requires confirmation in Zotero.

  Banyan cannot verify the app’s identity. This grants access to any local app using this name. Allow only if you just initiated the connection. You can revoke access under External connections in settings.
