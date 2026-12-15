startup-begin = 插件加载中
startup-finish = 插件已就绪

prefs-title = 榕树

styles-import-picker-title = 导入样式
styles-import-picker-filter-style = 样式文件 (*.js)
styles-import-picker-filter-any = 所有文件
styles-migration-title = 更新 Banyan 样式脚本
styles-migration-message =
    Banyan 已不再读取以下样式脚本中的旧声明。部分功能可能失效，样式也可能无法加载。

    { $files }

    请在脚本顶层使用新声明，并按《Banyan 样式开发入门》第 2、3、5 节更新字段和类型。

    { $changes }

    如果样式来自他人，请向作者获取新版。
styles-migration-more = 另有 { $count } 个文件，详见错误控制台
styles-migration-open = 打开样式开发教程
styles-migration-later = 稍后处理
styles-import-overwrite-confirm = 文件“{ $filename }”已存在，是否覆盖？
styles-overwrite-title = 覆盖样式
styles-id-overwrite-confirm = 样式“{ $aTitle }”的ID与已存在的样式“{ $bTitle }”冲突，是否覆盖？
styles-filename-overwrite-confirm = 文件“{ $filename }”已存在，是否覆盖？
styles-delete-title = 删除样式
styles-delete-confirm = { $count ->
    [one] 将删除“{ $title }”样式，是否继续？
   *[other] 将删除包括“{ $title }”在内的{ $count }个样式，是否继续？
}

inaccessible-items-title = 检测到不可访问的条目
inaccessible-items-intro = 此文档中有一些条目不可访问：
inaccessible-items-count-cross-library = { $count } 个条目来自其他用户的个人文库
inaccessible-items-count-deleted = { $count } 个条目已被删除
inaccessible-items-count-unknown-group = { $count } 个条目来自无法访问的群组文库
inaccessible-items-count-invalid-uri = { $count } 个条目的 URI 格式无效
inaccessible-items-reason-heading = 这通常发生在以下情况：
inaccessible-items-reason-shared = 文档使用个人文库条目创建后与他人共享
inaccessible-items-reason-deleted = 条目在引用后被删除
inaccessible-items-reason-group-access = 群组文库的访问权限被撤销
inaccessible-items-solution-heading = 建议的解决方案：
inaccessible-items-solution-group = 协作使用：创建一个共享的群组文库并使用其中的条目
inaccessible-items-solution-group-link = 参见：https://www.zotero.org/support/groups
inaccessible-items-solution-import = 个人使用：将这些条目导入到你的文库（点击“导入条目”）
inaccessible-items-solution-deleted = 已被删除的条目：请从文库重新插入引用，或继续使用缓存数据生成引用
inaccessible-items-solution-unknown-group = 无法访问的群组：请联系群组管理员恢复权限，或改用有权访问的条目
inaccessible-items-solution-ignore = 忽略：继续操作但不同步这些条目（将使用缓存数据）
inaccessible-items-action-heading = 你想如何操作？
inaccessible-items-button-import = 导入条目
inaccessible-items-button-ignore = 忽略
inaccessible-items-button-cancel = 取消

inaccessible-items-desc-deleted = 该条目已从文库中删除
inaccessible-items-desc-cross-library = 该条目来自其他用户的个人文库
inaccessible-items-desc-unknown-group = 该条目来自你无权访问的群组文库
inaccessible-items-desc-invalid-uri = 条目 URI 格式无效

server-origin-auth-intro = { $clientName } 正在请求访问 Banyan 的本地端点。
server-origin-auth-origin = 来源：{ $origin }
server-origin-auth-prompt = 允许此网站使用 Banyan 的本地接口吗？它可以请求引文和条目数据、打开对话框。将文档条目加入文库仍需你在 Zotero 中确认。Banyan 会记住此网站，你可以在设置的“外部连接”中撤销许可。
server-native-auth-prompt = 允许自称“{ $clientName }”的本地程序使用 Banyan 的本地接口吗？

  程序可以请求引文和条目数据、打开对话框。将文档条目加入文库仍需你在 Zotero 中确认。

  Banyan 无法核实程序身份。授权后，所有使用此名称的本地程序都可访问。仅在你刚刚发起连接时允许。你可以在设置的“外部连接”中撤销许可。
