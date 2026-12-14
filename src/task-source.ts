import type { Task } from "./plan.js";

export function tasksFrom(text: string): Task[] {
  const tasks = numberedTasks(text);
  if (!tasks.length) throw new Error("No numbered checkbox tasks found");
  return tasks;
}

// Diagnostics also need the empty list when the last task was removed.
export function numberedTasks(text: string): Task[] {
  const tasks: Task[] = [];
  let fence: string | undefined;
  text.replace(/\r\n/g, "\n").split("\n").forEach((line, i) => {
    const f = line.match(/^\s*(`{3,}|~{3,})/);
    if (f) {
      if (!fence) fence = f[1];
      else if (f[1][0] === fence[0] && f[1].length >= fence.length)
        fence = undefined;
      return;
    }
    if (fence) return;
    const box = line.match(/^\s*[-*+]\s+\[([ xX])\]\s+(.*)$/);
    if (!box) return;
    const m = box[2].match(/^(\d+(?:\.\d+)+)\s+(.+?)\s*$/);
    if (!m)
      throw new Error(
        `Checkbox on line ${i + 1} requires a numbered identifier such as 2.1 and a description`,
      );
    if (tasks.some((t) => t.id === m[1]))
      throw new Error(`Duplicate task number: ${m[1]}`);
    tasks.push({
      id: m[1],
      description: m[2],
      completed: box[1] !== " ",
      line: i,
    });
  });
  return tasks;
}
