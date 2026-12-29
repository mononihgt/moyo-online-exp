import {createContext, useContext, useMemo, useState} from "react";
import type {ReactElement, ReactNode} from "react";
import {Archive, ArrowLeft, ChevronRight, FileText, ClipboardList, BookOpen, SlidersHorizontal} from "lucide-react";
import type {MapGroupVersion, VersionStatus} from "../shared/types";
import {BoardCanvas} from "../shared/board/BoardCanvas";
import {Modal, useUi} from "./ui";
import {adminApi, errorMessage} from "./api";

type ArchiveKind = "troop-profiles" | "game-rule-profiles" | "map-groups" | "instructions" | "questionnaires";
type ArchiveItem = {id:string; name:string; status:VersionStatus; version:number};

function archiveWarning(kind:ArchiveKind) {
  return (kind === "map-groups" ? "关联的所有已发布指导语将同时归档。" : "") +
    "已有引用保留，归档后无法直接恢复为已发布。";
}

export function ArchiveMaterial({kind, item, refresh, close}: {
  kind: ArchiveKind;
  item: {id:string; name:string; status:VersionStatus; version:number} | null;
  refresh: () => Promise<unknown>;
  close: (open:boolean) => void;
}) {
  const {confirm, notify} = useUi();
  const [busy,setBusy] = useState(false);
  if (item?.status !== "published") return null;
  async function archive() {
    if (!item || !await confirm({
      title:"归档材料",
      message:"确认归档「" + item.name + " · 第 " + item.version + " 版」？" + archiveWarning(kind),
      confirmLabel:"确认归档",
    })) return;
    setBusy(true);
    try {
      await adminApi.post("/materials/" + kind + "/" + item.id + "/archive");
      close(false);
      notify("已归档 " + item.name);
      await refresh();
    } catch (error) {
      notify(errorMessage(error),"error");
    } finally {
      setBusy(false);
    }
  }
  return <button type="button" className="admin-btn admin-btn-secondary" disabled={busy}
    onClick={() => void archive()} data-testid="material-archive"><Archive size={16}/>归档</button>;
}

const Filter = createContext({query:"",state:""});
const MaterialSelection = createContext<{selecting:boolean; selected:string[]; toggle:(id:string)=>void}>({
  selecting:false, selected:[], toggle:()=>{},
});

export function MaterialCard({id, status, active, onOpen, testId, children}: {
  id: string;
  status: VersionStatus;
  active: boolean;
  onOpen: () => void;
  testId: string;
  children: ReactNode;
}) {
  const {selecting, selected, toggle} = useContext(MaterialSelection);
  const checked = selected.includes(id);
  return <button type="button"
    className={`admin-version-item${!selecting && active ? " active" : ""}`}
    data-phase={status}
    data-selected={selecting && status === "published" ? checked : undefined}
    aria-pressed={selecting && status === "published" ? checked : undefined}
    aria-current={!selecting && active ? "true" : undefined}
    onClick={() => {
      if (selecting) {
        if (status === "published") toggle(id);
        return;
      }
      onOpen();
    }}
    data-testid={testId}>
    {children}
  </button>;
}

export function Library({children, batch, open, close, title, resume, error}: {
  batch?: {kind: ArchiveKind; items: ArchiveItem[]; refresh: () => Promise<unknown>};
  children: [ReactElement, ReactElement];
  open: boolean;
  close: () => void;
  title: string;
  resume?: () => void;
  error?: string | null;
}) {
  const {confirm, notify} = useUi();
  const [archive, setArchive] = useState(false);
  const [query,setQuery] = useState("");
  const [state,setState] = useState("");
  const [selecting,setSelecting] = useState(false);
  const [selected,setSelected] = useState<string[]>([]);
  const [busy,setBusy] = useState(false);
  const [list, editor] = children;
  const candidates = batch && !archive && state !== "draft"
    ? batch.items.filter(item => item.status === "published" &&
        item.name.toLowerCase().includes(query.trim().toLowerCase()))
    : [];
  const selectedItems = batch ? batch.items.filter(item => selected.includes(item.id)) : [];
  const allSelected = candidates.length > 0 && candidates.every(item => selected.includes(item.id));
  const someSelected = candidates.some(item => selected.includes(item.id));

  function stopSelecting() {
    setSelecting(false);
    setSelected([]);
  }

  function toggle(id: string) {
    setSelected(ids => ids.includes(id) ? ids.filter(value => value !== id) : [...ids, id]);
  }

  function toggleAll(checked: boolean) {
    const visibleIds = candidates.map(item => item.id);
    setSelected(current => checked
      ? [...current, ...visibleIds.filter(id => !current.includes(id))]
      : current.filter(id => !visibleIds.includes(id)));
  }

  async function archiveSelected() {
    if (!batch || !selectedItems.length) return;
    if (!await confirm({
      title: "归档 " + selectedItems.length + " 个版本",
      message: selectedItems.map(item => item.name + " v" + item.version).join("\n") + "。" + archiveWarning(batch.kind),
      confirmLabel: "确认归档",
    })) return;
    setBusy(true);
    try {
      const result = await adminApi.post<{archived:number; linkedInstructions:number}>(
        "/materials/" + batch.kind + "/archive", {versionIds:selectedItems.map(item => item.id)});
      stopSelecting();
      notify("已归档 " + result.archived + " 个版本" +
        (result.linkedInstructions ? "和 " + result.linkedInstructions + " 份指导语" : ""));
      await batch.refresh();
    } catch (error) {
      notify(errorMessage(error),"error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="library" data-archive={archive} data-selecting={selecting}>
      <div className="library-tools">
        <input type="search" className="admin-input" placeholder={"搜索"+title} aria-label={"搜索"+title}
          value={query} onChange={e=>{setQuery(e.target.value); if (selecting) setSelected([]);}}/>
        {!archive && <select className="admin-select" value={state} aria-label="版本状态"
          onChange={e=>{setState(e.target.value); if (selecting) stopSelecting();}}>
          <option value="">全部状态</option><option value="published">已发布</option><option value="draft">草稿</option>
        </select>}
        <span style={{flex:1}}/>
        {batch && !archive && state !== "draft" && (selecting
          ? <button type="button" className="admin-btn admin-btn-secondary" disabled={busy}
              onClick={stopSelecting}>退出批量归档</button>
          : <button type="button" className="admin-btn admin-btn-secondary" disabled={!candidates.length}
              onClick={() => {setSelecting(true); setSelected([]);}}>批量归档</button>)}
        {resume && !selecting && <button type="button" className="admin-btn admin-btn-secondary" onClick={resume}>继续编辑新草稿</button>}
        <button className="admin-btn admin-btn-secondary"
          onClick={() => {setArchive(!archive); setQuery("");setState(""); if (selecting) stopSelecting();}}>
          {archive ? <ArrowLeft size={17}/> : <Archive size={17}/>}
          {archive ? "返回材料库" : "已归档"}
        </button>
      </div>
      {selecting && <div className="library-bulk">
        <label className="room-select">
          <input type="checkbox" checked={allSelected} disabled={busy}
            ref={node => { if (node) node.indeterminate = someSelected && !allSelected; }}
            onChange={e => toggleAll(e.target.checked)} />
          全选
        </label>
        <strong aria-live="polite">{busy ? "处理中" : "已选 " + selected.length + " 个版本"}</strong>
        <button type="button" className="admin-link-button" disabled={busy || !selected.length}
          onClick={() => setSelected([])}>取消选择</button>
        <button type="button" className="admin-btn admin-btn-sm admin-btn-primary"
          disabled={busy || !selected.length} onClick={() => void archiveSelected()}>归档所选（{selected.length}）</button>
      </div>}
      <MaterialSelection.Provider value={{selecting, selected, toggle}}>
        <Filter.Provider value={{query:query.trim().toLowerCase(),state:archive?"archived":state}}>{list}</Filter.Provider>
      </MaterialSelection.Provider>
      <p className="library-empty">{query || state ? "未找到匹配的版本" : archive ? "没有已归档的版本" : "暂无使用中的版本"}</p>
      {open && <Modal title={title} wide onClose={close}>
        <div className="material-panel">
          {error && <div className="admin-error" role="alert">{error}</div>}
          {editor}
        </div>
      </Modal>}
    </div>
  );
}

export function Thumbnail({group, size=168}: {group:MapGroupVersion; size?:number}) {
  const {rows,cols,spawns,maps,profile}=group;
  const cell = Math.max(2, Math.floor(size/Math.max(rows, cols)));
  const board=useMemo(()=>{
    const owners=Array(rows*cols).fill(0);
    const soldiers=Array(rows*cols).fill(0);
    owners[spawns.A]=1;
    owners[spawns.B]=2;
    soldiers[spawns.A]=profile.rows[0].soldiersA;
    soldiers[spawns.B]=profile.rows[0].soldiersB;
    return {rows,cols,owners,soldiers};
  },[rows,cols,spawns,profile]);
  return <span className="map-thumb">
    {maps.map(map=><BoardCanvas key={map.slot}
      width={cols*cell} height={rows*cell} cols={cols} rows={rows}
      visuals={map.cells.map((backgroundAssetId,i)=>({backgroundAssetId,color:map.colors[i]}))}
      surface={map.surface} divider={map.divider} pieceInk={group.pieceInk}
      board={board} drawPieces={size>=100} drawInteraction={false} animationPaused
      ariaLabel={map.name}/>)}
  </span>;
}

export function Face({name,status,version,children,kind}:{
  name:string; status:VersionStatus; version:number; children?:ReactNode;
  kind?: "consent" | "survey" | "guide" | "rule";
}) {
  const Icon = kind === "survey" ? ClipboardList : kind === "guide" ? BookOpen :
    kind === "rule" ? SlidersHorizontal : FileText;
  const {query,state}=useContext(Filter);
  if ((state && state !== status) || !name.toLowerCase().includes(query)) return null;
  return <>
    <span className="tile-art">
      {children ?? <span className="tile-paper"><Icon size={32}/><i/><i/><i/><i/></span>}
      {status==="draft" && <span className="draft-mark">草稿</span>}
    </span>
    <span className="tile-title">{name} {status!=="published" && " · v"+version}<ChevronRight size={16}/></span>
  </>;
}

export function MapChoice({groups,value,choose,disabled}:{
  groups: MapGroupVersion[]; value: string; choose:(id:string)=>void; disabled?:boolean;
}) {
  const [archived,setArchived]=useState(false);
  const [open,setOpen]=useState(false);
  const current = groups.find(group => group.versionId === value);
  return <div className="map-choice">
    <button className="map-choice-toggle" type="button" aria-expanded={open} disabled={disabled}
      onClick={() => setOpen(!open)}>
      {current && <Thumbnail group={current} size={56}/>}
      <strong>{current ? current.name + " · v" + current.version + (current.status === "archived" ? "（已归档）" : "") : "选择地图组"}</strong>
      <span>{open ? "收起" : current ? "更换地图组" : "展开"}</span><ChevronRight size={18}/>
    </button>
    {open && <>
    <div className="choice-grid" role="group" aria-label="地图组">
      {groups.filter(g=>g.status!=="archived" || archived || g.versionId===value).map(g=>
        <button type="button" key={g.versionId} disabled={disabled}
          aria-pressed={value===g.versionId} onClick={()=>{choose(g.versionId);setOpen(false);}}>
          <Thumbnail group={g} size={115}/>
          <span>{g.name} · v{g.version}{g.status==="archived" && "（已归档）"}</span>
        </button>
      )}
    </div>
    {groups.some(g=>g.status==="archived") &&
      <button type="button" className="admin-link-button" onClick={()=>setArchived(!archived)}>
        {archived?"收起归档版本":"查看归档版本"}
      </button>}
    </>}
  </div>;
}
