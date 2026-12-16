import { useEffect, useRef, useState } from "react";
import { motion } from "motion/react";
import { canvasToBlob, CARD_COUNTS, CARD_H, CARD_W, drawShareCard, type ShareCardData } from "../lib/shareCard";
import { IconDownload } from "./Icons";

interface ShareCardProps {
  data: ShareCardData;
  fileName: string;
}

/** What the card says, for someone who cannot see it: the same words it prints. */
function spoken(data: ShareCardData): string {
  const parts = [
    `${data.masthead}. ${data.actLine}. ${data.title}`,
    data.verdict.join(", "),
    `${CARD_COUNTS.replies.toLowerCase()}, ${data.repliesUsed} of ${data.repliesAllowed}`,
  ];
  if (data.worst) parts.push(`${CARD_COUNTS.worst.toLowerCase()}: ${data.worst.toLowerCase()}`);
  return `${parts.join(". ")}.`;
}

/**
 * The 1200×630 card, drawn on a canvas in the browser and saved as a PNG. It
 * carries the story's result only, and the same result is always the same
 * picture.
 */
export function ShareCard({ data, fileName }: ShareCardProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [ready, setReady] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const signature = JSON.stringify(data);

  useEffect(() => {
    let cancelled = false;
    const canvas = canvasRef.current;
    if (!canvas) return;
    setReady(false);
    void drawShareCard(canvas, data).then(() => {
      if (!cancelled) setReady(true);
    });
    return () => {
      cancelled = true;
    };
    // data is compared by value through its signature
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature]);

  const download = async () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const blob = await canvasToBlob(canvas);
    if (!blob) {
      setNote("The card could not be saved in this browser.");
      return;
    }
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 4000);
    setNote("Saved. It carries the verdict only: nothing you typed.");
  };

  const copyLink = async () => {
    const url = `${window.location.origin}/game`;
    try {
      await navigator.clipboard.writeText(url);
      setNote("Link copied. Send them to the doors.");
    } catch {
      setNote("Copy the address from your browser bar.");
    }
  };

  const share = async () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const blob = await canvasToBlob(canvas);
    if (!blob) return;
    const file = new File([blob], fileName, { type: "image/png" });
    try {
      await navigator.share({ files: [file], title: "Hotel Alibi" });
    } catch {
      /* the player closed the share sheet */
    }
  };

  const canShare =
    typeof navigator !== "undefined" &&
    typeof navigator.canShare === "function" &&
    (() => {
      try {
        return navigator.canShare({ files: [new File([""], fileName, { type: "image/png" })] });
      } catch {
        return false;
      }
    })();

  return (
    <div className="sharecard">
      <motion.div
        className="sharecard__frame"
        initial={{ opacity: 0, y: 30, rotate: -2 }}
        whileInView={{ opacity: 1, y: 0, rotate: -0.6 }}
        viewport={{ once: true, amount: 0.3 }}
        transition={{ type: "spring", stiffness: 120, damping: 16 }}
      >
        <canvas
          ref={canvasRef}
          width={CARD_W}
          height={CARD_H}
          role="img"
          aria-label={spoken(data)}
        />
      </motion.div>
      <div className="sharecard__actions">
        <button type="button" className="btn btn--evidence" data-sfx="shutter" onClick={download} disabled={!ready}>
          <IconDownload /> Download PNG
        </button>
        <button type="button" className="btn btn--ghost" onClick={copyLink}>
          Copy link
        </button>
        {canShare && (
          <button type="button" className="btn btn--ghost" onClick={share} disabled={!ready}>
            Share
          </button>
        )}
      </div>
      <p className="sharecard__note" role="status">
        {note ?? "1200 × 630. Carries the verdict only: no chat, nothing you typed."}
      </p>
    </div>
  );
}
