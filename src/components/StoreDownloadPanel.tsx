import { Icon } from "./Icons";
import { Modal } from "./Modal";
import { storeKey, storeSourceLabel } from "../lib/storeCatalog";
import type { StoreDownloadJob } from "../lib/useStoreDownloads";

interface JobControls {
  onCancel: (job: StoreDownloadJob) => void;
  onRetry: (job: StoreDownloadJob) => void;
  onDismiss: (job: StoreDownloadJob) => void;
  canRetry: boolean;
}

export function StoreJobStatus({
  job, onCancel, onRetry, onDismiss, canRetry, allowRemove = false,
}: JobControls & { job: StoreDownloadJob; allowRemove?: boolean }) {
  return (
    <div className="store-job-status">
      <p className="store-sheet__notice" role="status">{job.label}</p>
      {job.error ? <p className="store-sheet__error">{job.error}</p> : null}
      <div className="store-job-status__actions">
        {job.phase === "active" ? (
          <button type="button" className="text-button" onClick={() => onCancel(job)} disabled={job.label === "正在取消…"}>取消下载</button>
        ) : null}
        {["partial", "failed", "cancelled"].includes(job.phase) ? (
          <button type="button" className="text-button" onClick={() => onRetry(job)} disabled={!canRetry}>
            {job.phase === "partial" ? "重试未入库文件" : "重试下载"}
          </button>
        ) : null}
        {job.phase === "partial" || (job.phase !== "active" && allowRemove) ? (
          <button type="button" className="text-button" onClick={() => onDismiss(job)}>
            {job.phase === "partial" ? "放弃重试" : "移除记录"}
          </button>
        ) : null}
      </div>
    </div>
  );
}

export function StoreDownloadPanel({
  open, onClose, jobs, onCancel, onRetry, onDismiss,
}: Omit<JobControls, "canRetry"> & { open: boolean; onClose: () => void; jobs: StoreDownloadJob[] }) {
  return (
    <Modal open={open} onClose={onClose} ariaLabel="下载任务" ariaModal className="store-download-panel">
      <header>
        <h2>下载任务</h2>
        <button type="button" className="icon-button" aria-label="关闭下载任务" onClick={onClose}><Icon name="x" size={17} /></button>
      </header>
      <div className="store-download-panel__list">
        {jobs.length ? jobs.map((job) => (
          <article key={storeKey(job.entry)} className="store-download-panel__job">
            <h3>{job.entry.title}</h3>
            <small>{storeSourceLabel(job.entry.source)}</small>
            <StoreJobStatus
              job={job}
              onCancel={onCancel}
              onRetry={onRetry}
              onDismiss={onDismiss}
              canRetry={!jobs.some((item) => item.entry.source === job.entry.source && item.phase === "active")}
              allowRemove
            />
          </article>
        )) : <p className="store-download-panel__empty">还没有下载任务。</p>}
      </div>
    </Modal>
  );
}
