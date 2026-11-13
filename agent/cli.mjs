import { callTool } from './client.mjs';
const name = process.argv[2];
if (!name || name === 'help') {
  console.log('节点删除: canvas_delete_nodes（nodeIds、preview默认true；正式执行需preview:false与confirmDelete:true；非空组需明确includeChildren:true）。不删除公司或MinIO素材。');
  console.log('影流 Agent CLI: status | projects | models | canvases | canvas_set_target | assets | upload_asset | jobs | canvas_read | canvas_create | canvas_rename | canvas_duplicate | canvas_delete_empty | canvas_group | canvas_ungroup | canvas_arrange | canvas_create_node | canvas_update_node | canvas_connect | canvas_batch | canvas_generate | generate_image | generate_video | request_status | archive_asset | archives | download_asset | download_zip | canvas_get\n节点流程：确认项目和画布 → canvas_read → 修改（expectedRevision）→ canvas_generate。参数通过 host scripts/agent.mjs TOOL --json JSON 或 --file 请求文件提供。upload_asset 支持 filePath 本机绝对路径，单文件20MiB。canvas_arrange 默认只预览，preview:false应用。画布复制/改名/删空画布的expectedStorageRevision来自canvas_get。生成需要confirmPaid:true。同一逻辑请求重试必须复用requestId。');
} else {
  try {
    let raw = '';
    if (process.argv[3] === '--stdin') for await (const chunk of process.stdin) raw += chunk;
    else raw = process.argv[3] || '{}';
    const data = await callTool(name, JSON.parse(raw || '{}'));
    console.log(JSON.stringify(data, null, 2));
    if (data?.state === 'unknown') process.exitCode = 2;
  } catch (error) { console.error(JSON.stringify({ error: error.message, status: error.status, conflicts: error.conflicts })); process.exitCode = 1; }
}
