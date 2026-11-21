/**
 * Incremental text/event-stream parser: feed it decoded chunks as they arrive (an event can be
 * split across chunks); it calls `onEvent` once per complete event. Comments (": ping") are skipped.
 */
export function createSseParser(onEvent: (event: string, data: string) => void) {
  let buffer = "";
  let event = "message";
  let data: string[] = [];

  const line = (raw: string) => {
    if (raw === "") {
      if (data.length) onEvent(event, data.join("\n"));
      event = "message";
      data = [];
      return;
    }
    if (raw.startsWith(":")) return;
    const colon = raw.indexOf(":");
    const field = colon < 0 ? raw : raw.slice(0, colon);
    const value = colon < 0 ? "" : raw.slice(colon + 1).replace(/^ /, "");
    if (field === "event") event = value;
    else if (field === "data") data.push(value);
  };

  return (chunk: string) => {
    buffer += chunk;
    const lines = buffer.split(/\r\n|\r|\n/);
    buffer = lines.pop() ?? "";
    lines.forEach(line);
  };
}
