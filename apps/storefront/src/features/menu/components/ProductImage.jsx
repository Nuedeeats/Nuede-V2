import { ImageOff } from "lucide-react";
import { useEffect, useRef, useState } from "react";

/** Renders a catalog image with a consistent placeholder fallback on absence/error. */
export function ProductImage({ src, alt, className = "", eager = false }) {
  const [state, setState] = useState(src ? "loading" : "missing");
  const imageRef = useRef(null);
  const showImage = src && state !== "broken";

  // Prerendered <img> tags start downloading before React hydrates, so a fast or
  // cached image can finish before onLoad/onError are attached and those events
  // are never seen. Read the element's settled state once React owns it.
  useEffect(() => {
    const image = imageRef.current;
    if (!image || !image.complete) return;
    setState(image.naturalWidth > 0 ? "loaded" : "broken");
  }, [src]);

  return (
    <div className={`relative aspect-[4/3] overflow-hidden bg-brand-100 ${className}`}>
      {state === "loading" ? <div className="absolute inset-0 animate-pulse bg-gradient-to-br from-brand-100 via-surface to-line" aria-hidden="true" /> : null}
      {showImage ? (
        <img ref={imageRef} src={src} alt={alt} className={`size-full object-cover transition-opacity duration-300 ${state === "loaded" ? "opacity-100" : "opacity-0"}`} loading={eager ? "eager" : "lazy"} fetchPriority={eager ? "high" : "auto"} decoding="async" onLoad={() => setState("loaded")} onError={() => setState("broken")} />
      ) : (
        <div className="absolute inset-0 grid place-items-center bg-gradient-to-br from-brand-100 via-canvas to-line text-brand-700" role="img" aria-label={`${alt} image unavailable`}>
          <div className="text-center"><ImageOff className="mx-auto size-7" aria-hidden="true" /><span className="mt-2 block text-xs font-semibold">Image unavailable</span></div>
        </div>
      )}
    </div>
  );
}
