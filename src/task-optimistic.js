// Pure projection for fast task checkboxes; no changes to tasks outside request.
export function applyTaskStatus(rows, args, actorId, confirmed = false) {
  const taskId = args.p_task_id;
  return rows.map(row => {
    if (row.id !== taskId) return row;
    if (confirmed && row.version > args.p_version + 1) return row;
    const result = {
      ...row,
      done: args.p_done,
      done_by: args.p_done ? actorId : null,
    };
    if (confirmed) result.version = Math.max(row.version, args.p_version + 1);
    return result;
  });
}
