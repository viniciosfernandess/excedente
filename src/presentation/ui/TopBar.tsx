import { useEffect, useRef, useState } from "react";
import { STAGES, type StageId, stageIndex } from "../stages";

interface Props {
  stage: StageId;
  presenting: boolean;
  onSelectStage: (id: StageId) => void;
  onStart: () => void;
  onExit: () => void;
  onOverview: () => void;
}

/**
 * Free mode: camera reset, stage picker and "start". Presentation mode: the picker gives way to
 * previous/next arrows (also ← → on the keyboard) and an exit button (also Esc).
 */
export function TopBar({ stage, presenting, onSelectStage, onStart, onExit, onOverview }: Props) {
  const [open, setOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const position = stageIndex(stage);
  const current = STAGES[position]!;

  useEffect(() => {
    if (!open) return;
    const close = (event: MouseEvent | KeyboardEvent) => {
      if (event instanceof KeyboardEvent ? event.key === "Escape" : !menuRef.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", close);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", close);
    };
  }, [open]);

  const go = (offset: number) => {
    const next = STAGES[position + offset];
    if (next) onSelectStage(next.id);
  };

  return (
    <header className="topbar">
      <div className="brand">
        <span className="brand__mark" aria-hidden />
        <div>
          <strong>EXCEDENTE</strong>
          <span>energia limpa que o Brasil joga fora</span>
        </div>
      </div>

      {presenting ? (
        <div className="topbar__actions presenter">
          <button className="icon-btn icon-btn--lg" aria-label="Etapa anterior" disabled={position === 0} onClick={() => go(-1)}>
            ‹
          </button>
          <div className="presenter__now">
            <span className="stage-menu__index">
              {current.index} / {String(STAGES.length).padStart(2, "0")}
            </span>
            <strong>{current.title}</strong>
          </div>
          <button
            className="icon-btn icon-btn--lg"
            aria-label="Próxima etapa"
            disabled={position === STAGES.length - 1}
            onClick={() => go(1)}
          >
            ›
          </button>
          <button className="btn btn--ghost" onClick={onExit} aria-label="Sair da apresentação">
            ✕<span className="btn__label"> Sair da apresentação</span>
          </button>
        </div>
      ) : (
        <div className="topbar__actions">
          {stage !== "panorama" && (
            <button className="btn btn--ghost" type="button" onClick={onOverview}>
              {stage === "inicio" ? "◎" : "⌂"}
              <span className="btn__label">{stage === "inicio" ? "Visão do Brasil" : "Central"}</span>
            </button>
          )}
          <div className="stage-menu" ref={menuRef}>
            <button className="btn btn--ghost" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
              <span className="stage-menu__index">{current.index}</span>
              <span className="stage-menu__title">{current.title}</span>
              <span className="stage-menu__chevron" aria-hidden>
                ▾
              </span>
            </button>
            {open && (
              <ul className="stage-menu__list" role="menu">
                {STAGES.map((item) => (
                  <li
                    key={item.id}
                    role="menuitem"
                    aria-current={item.id === stage}
                    onClick={() => {
                      setOpen(false);
                      onSelectStage(item.id);
                    }}
                  >
                    <span className="stage-menu__index">{item.index}</span>
                    <div>
                      <strong>{item.title}</strong>
                      <span>{item.subtitle}</span>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <button className="btn btn--primary" type="button" onClick={onStart} aria-label="Iniciar apresentação">
            ▶<span className="btn__label">Iniciar apresentação</span>
          </button>
        </div>
      )}
    </header>
  );
}
