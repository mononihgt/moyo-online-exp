import { exportFilename, saveDownload } from "../shared/api";
import { formatShanghaiDate } from "../shared/format";
import type { RoomSummary } from "../shared/types";

export async function downloadAnalysis(selection: RoomSummary | RoomSummary[]) {
  const { unzipSync, zipSync, strFromU8, strToU8 } = await import("fflate");
  const rooms = Array.isArray(selection) ? selection : [selection];
  const files: Record<string, Uint8Array> = {};
  const entries = [];
  let schemaVersion: number | undefined;
  let filename = "";
  for (const { id, internalLabel } of rooms) {
    const response = await fetch("/admin/api/rooms/" + id + "/analysis.zip");
    if (!response.ok) throw new Error(internalLabel + " 导出失败，HTTP " + response.status);
    filename = exportFilename(response);
    const folder = "rooms/" + filename.slice(0, -4);
    if (!filename.endsWith(".zip") || /[\\/]/.test(filename) || files[folder + "/manifest.json"]) {
      throw new Error("房间文件名无效或重复，请刷新列表后重新导出");
    }
    const data = unzipSync(new Uint8Array(await response.arrayBuffer()));
    const manifest = JSON.parse(strFromU8(data["manifest.json"]));
    if (manifest.roomId !== id || manifest.containsPII !== false || manifest.mediaIncluded !== Boolean(data["media/manifest.json"]) ||
        (schemaVersion !== undefined && schemaVersion !== manifest.schemaVersion)) {
      throw new Error(internalLabel + " 分析文件清单不匹配");
    }
    schemaVersion = manifest.schemaVersion;
    for (const [path, bytes] of Object.entries(data)) {
      if (path.split(/[\\/]/).includes("..")) throw new Error("分析文件路径无效");
      files[folder + "/" + path] = bytes;
    }
    const { room } = JSON.parse(strFromU8(data["room.json"]));
    entries.push({ roomId: id, internalLabel: room.internalLabel, startsAt: room.startsAt,
      status: room.status, archiveReason: room.archiveReason, folder, rowCounts: manifest.rowCounts });
  }
  const now = new Date();
  files["manifest.json"] = strToU8(JSON.stringify({
    schemaVersion, exportedAt: now.toISOString(), containsPII: false, mediaIncluded: Object.keys(files).some(path => path.includes("/media/")),
    roomCount: entries.length, rooms: entries,
  }, null, 2));
  if (Array.isArray(selection)) {
    filename = "Moyo_所选房间_" + rooms.length + "间_" + formatShanghaiDate(now, "") + ".zip";
  }
  saveDownload(new Blob([zipSync(files, { level: 1 })], { type: "application/zip" }), filename);
}
