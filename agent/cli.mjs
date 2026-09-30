import { callTool } from './client.mjs';
const name = process.argv[2];
if (!name || name === 'help') {
  console.log('影流 Agent CLI: status | projects | models | canvases | canvas_set_target | assets | jobs | canvas_read | canvas_create_node | canvas_update_node | canvas_connect | canvas_generate | generate_image | generate_video | request_status | archive_asset | archives | canvas_get\n节点流程：projects → canvases → 确认项目和画布 → canvas_read → create/update/connect（expectedRevision）→ canvas_generate。参数通过 --json JSON 或 --file 文件提供。生成需要 confirmPaid:true。同一请求重试必须复用 requestId。');
} else {
  try {
    let raw = '';
    if (process.argv[3] === '--stdin') for await (const chunk of process.stdin) raw += chunk;
    else raw = process.argv[3] || '{}';
    const data = await callTool(name, JSON.parse(raw || '{}'));
    console.log(JSON.stringify(data, null, 2));
    if (data?.state === 'unknown') process.exitCode = 2;
  } catch (error) { console.error(JSON.stringify({ error: error.message })); process.exitCode = 1; }
}
