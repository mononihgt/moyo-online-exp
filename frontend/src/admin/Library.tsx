import {createContext, useContext, useMemo, useState} from "react";
import type {ReactElement, ReactNode} from "react";
import {Archive, ArrowLeft, ChevronRight, FileText, ClipboardList, BookOpen, SlidersHorizontal} from "lucide-react";
import type {MapGroupVersion, VersionStatus} from "../shared/types";
import {BoardCanvas} from "../shared/board/BoardCanvas";
import {Modal, useUi} from "./ui";
import {adminApi, errorMessage} from "./api";

export function ArchiveMaterial({kind, item, refresh, close}: {
  kind: "troop-profiles" | "game-rule-profiles" | "map-groups" | "instructions" | "questionnaires";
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
      message:"确认归档「" + item.name + " · 第 " + item.version + " 版」？归档后可在已归档列表查看，已有引用保留。此版本无法直接恢复为已发布。",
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

export function Library({children, open, close, title, resume, error}: {
  children: [ReactElement, ReactElement];
  open: boolean;
  close: () => void;
  title: string;
  resume?: () => void;
  error?: string | null;
}) {
  const [archive, setArchive] = useState(false);
  const [query,setQuery] = useState("");
  const [state,setState] = useState("");
  const [list, editor] = children;
  return (
    <div className="library" data-archive={archive}>
      <div className="library-tools">
        <input type="search" className="admin-input" placeholder={"搜索"+title} aria-label={"搜索"+title}
          value={query} onChange={e=>setQuery(e.target.value)}/>
        {!archive && <select className="admin-select" value={state} aria-label="版本状态" onChange={e=>setState(e.target.value)}>
          <option value="">全部状态</option><option value="published">已发布</option><option value="draft">草稿</option>
        </select>}
        <span style={{flex:1}}/>
        {resume && <button type="button" className="admin-btn admin-btn-secondary" onClick={resume}>继续编辑新草稿</button>}
        <button className="admin-btn admin-btn-secondary" onClick={() => {setArchive(!archive); setQuery("");setState("");}}>
          {archive ? <ArrowLeft size={17}/> : <Archive size={17}/>}
          {archive ? "返回材料库" : "已归档"}
        </button>
      </div>
      <Filter.Provider value={{query:query.trim().toLowerCase(),state:archive?"archived":state}}>{list}</Filter.Provider>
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
