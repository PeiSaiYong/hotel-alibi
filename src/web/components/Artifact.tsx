import type { DeskArtifactView } from "../../shared/contracts";
import { artifactImage } from "../lib/images";

interface ArtifactFaceProps {
  artifact: DeskArtifactView;
  /** Open = picked up and under the lamp, with its detail readable. */
  open: boolean;
  hotel: boolean;
}

const KIND_HEADER: Record<DeskArtifactView["kind"], [string, string]> = {
  receipt: ["Bar", "House copy"],
  cctv: ["CCTV", "Still frame"],
  valet_stub: ["Valet", "Claim stub"],
  kitchen_ticket: ["Kitchen", "Carbon · copy 2"],
  folio_ledger: ["Folio", "Night ledger"],
  calendar_note: ["Note", "Podium pad"],
};

function Filler({ rows }: { rows: number[] }) {
  return (
    <div className="art__filler" aria-hidden="true">
      {rows.map((width, index) => (
        <i key={index} style={{ width: `${width}%` }} />
      ))}
    </div>
  );
}

/**
 * One physical piece of evidence. Its character follows artifact.kind; the
 * words on it are only ever the API's own title and inspectableDetail.
 */
export function ArtifactFace({ artifact, open, hotel }: ArtifactFaceProps) {
  const [head, sub] = KIND_HEADER[artifact.kind];
  // Opened, the words come up as the paper arrives: no scanner bar, nothing to wait for.
  const detail = open ? <p className="art__detail prop-face">{artifact.inspectableDetail}</p> : null;

  if (artifact.kind === "cctv") {
    const frame = artifactImage(artifact.id);
    return (
      <div className={`art art--cctv${open ? " is-open" : ""}`}>
        <div className="cctv">
          <div className={`cctv__screen${open ? " prop-screen" : ""}`}>
            {frame ? (
              <img className="cctv__frame" src={frame} alt="" draggable={false} />
            ) : (
              <div className="cctv__ghost" aria-hidden="true" />
            )}
            <div className="cctv__noise" aria-hidden="true" />
            <div className="cctv__lines" aria-hidden="true" />
            <span className="cctv__rec" aria-hidden="true">
              <i /> REC
            </span>
            <span className="cctv__cam">{artifact.title}</span>
          </div>
          {open && <div className="cctv__caption">{detail}</div>}
        </div>
      </div>
    );
  }

  return (
    <div className={`art art--${artifact.kind}${open ? " is-open" : ""}`}>
      <div className="art__paper">
        {artifact.kind === "calendar_note" && <span className="art__clip" aria-hidden="true" />}
        {artifact.kind === "kitchen_ticket" && <span className="art__spike" aria-hidden="true" />}
        {artifact.kind === "valet_stub" && <span className="art__punch" aria-hidden="true" />}
        <p className="art__head">
          <b>{hotel ? `Hotel Alibi · ${head}` : head}</b>
          <span>{sub}</span>
        </p>
        <p className="art__title">{artifact.title}</p>
        {open ? detail : <Filler rows={artifact.kind === "receipt" ? [82, 64, 90, 48] : [88, 72, 56]} />}
        {artifact.kind === "receipt" && <span className="art__barcode" aria-hidden="true" />}
        {artifact.kind === "folio_ledger" && <span className="art__columns" aria-hidden="true" />}
      </div>
    </div>
  );
}
