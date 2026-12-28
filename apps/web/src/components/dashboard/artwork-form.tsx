"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

import { createArtwork, updateArtwork } from "@/app/actions/artworks";
import { FieldError, fieldProps } from "@/components/dashboard/field-error";
import {
  ARTWORK_CATEGORIES,
  ARTWORK_MEDIUMS,
  categoryLabel,
} from "@/features/marketplace/categories";
import { DECLARATION_TEXT } from "@/features/artworks/declaration";
import { MAX_ARTWORK_PRICE_PAISE, minArtworkPricePaise } from "@/features/artworks/price-bounds";
import { ImageDrop } from "@/features/upload/image-drop";
import type { FieldErrors } from "@/lib/form-result";

export interface EditableArtwork {
  id: string;
  title: string;
  year: number | null;
  medium: string | null;
  description: string | null;
  dimensions: string | null;
  status: string;
  category: string | null;
  pricePaise: number | null;
  isPublic: boolean;
  imageUrl: string | null;
  weightGrams?: number | null;
  condition?: string | null;
  editionSize?: number | null;
  editionNumber?: number | null;
  isSigned?: boolean;
  exhibitionOptIn?: boolean;
  /** 0139: set by an admin only. While on, the price may go down to ₹1. */
  isTestListing?: boolean;
}

/** Add a work, or edit `artwork`. Editing never forces older records to fill new fields. */
export function ArtworkForm({ artwork }: { artwork?: EditableArtwork } = {}) {
  const router = useRouter();
  const [error, setError] = useState("");
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [pending, setPending] = useState(false);
  const [image, setImage] = useState<{ url: string; publicId: string } | null>(
    null
  );
  // Width/height are two inputs but one stored `dimensions` string.
  const size = artwork?.dimensions?.match(/^(\d+) x (\d+) cm$/);
  const [width, setWidth] = useState(size?.[1] ?? "");
  const [height, setHeight] = useState(size?.[2] ?? "");
  // A size written some other way is kept unless both boxes are filled in.
  const keptDimensions = size ? "" : (artwork?.dimensions ?? "");

  async function submit(formData: FormData) {
    setPending(true);
    setError("");
    setFieldErrors({});
    try {
      const input = {
        title: formData.get("title"),
        year: formData.get("year") || undefined,
        medium: formData.get("medium"),
        description: formData.get("description"),
        dimensions: formData.get("dimensions"),
        status: formData.get("status"),
        category: formData.get("category") ?? undefined,
        price: formData.get("price") ?? undefined,
        weightGrams: formData.get("weightGrams") ?? undefined,
        condition: formData.get("condition") ?? undefined,
        editionSize: formData.get("editionSize") ?? undefined,
        editionNumber: formData.get("editionNumber") ?? undefined,
        isSigned: formData.get("isSigned") === "on",
        exhibitionOptIn: formData.get("exhibitionOptIn") === "on",
        isPublic: formData.get("isPublic") === "on",
        declarationAccepted: formData.get("declarationAccepted") === "on",
        imageUrl: image?.url,
        imagePublicId: image?.publicId,
      };
      const result = artwork ? await updateArtwork(artwork.id, input) : await createArtwork(input);
      if (!result.ok) {
        setError(result.message);
        setFieldErrors(result.fieldErrors ?? {});
        setPending(false);
        return;
      }
      router.push("/studio/artworks");
      router.refresh();
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Unable to save artwork"
      );
      setPending(false);
    }
  }

  return (
    <form
      action={submit}
      className="studio-card flex flex-col gap-5 p-6 md:p-8"
    >
      <div>
        <p className="studio-eyebrow">Catalogue record</p>
        <h2 className="text-studio-ink text-subsection mt-2">
          The work, in its own words
        </h2>
        <p className="text-studio-muted mt-2 text-sm leading-6">
          An image is optional, but adding one lets the work appear on your
          public profile when you publish it.
        </p>
      </div>
      <ImageDrop
        kind="artwork"
        label="Artwork image"
        hint="JPG, PNG, WebP or AVIF; up to 25 MB."
        onChange={(asset) =>
          setImage(asset ? { url: asset.url, publicId: asset.publicId } : null)
        }
      />
      <FieldError errors={fieldErrors} name="imageUrl" />
      {artwork?.imageUrl && !image && (
        <p className="text-studio-muted text-xs">The current image is kept unless you add a new one.</p>
      )}
      <label className="text-studio-ink flex flex-col gap-2 text-sm font-medium">
        Title
        <input
          className="studio-input"
          {...fieldProps(fieldErrors, "title")}
          placeholder="Untitled"
          defaultValue={artwork?.title}
          required
        />
        <FieldError errors={fieldErrors} name="title" />
      </label>
      <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
        <label className="text-studio-ink flex flex-col gap-2 text-sm font-medium">
          Year *
          {/* number, not free text: the action already coerces to int 1000-3000,
              so a typed word was only ever rejected after a round trip. */}
          <input
            className="studio-input"
            {...fieldProps(fieldErrors, "year")}
            type="number"
            min={1000}
            max={3000}
            step={1}
            required={!artwork}
            defaultValue={artwork?.year ?? undefined}
            placeholder="2026"
          />
          <FieldError errors={fieldErrors} name="year" />
        </label>
        <label className="text-studio-ink flex flex-col gap-2 text-sm font-medium">
          Medium *
          {/* datalist, not <select>: the medium list is a strong suggestion, and
              a practice we have not listed must still be typeable. */}
          <input
            className="studio-input"
            {...fieldProps(fieldErrors, "medium")}
            list="artwork-medium-options"
            required={!artwork}
            defaultValue={artwork?.medium ?? undefined}
            placeholder="Oil on canvas"
          />
          <datalist id="artwork-medium-options">
            {ARTWORK_MEDIUMS.map((m) => (
              <option key={m} value={m} />
            ))}
          </datalist>
          <FieldError errors={fieldErrors} name="medium" />
        </label>
      </div>
      <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
        <label className="text-studio-ink flex flex-col gap-2 text-sm font-medium">
          Dimensions (cm) *
          {/* Two numbers, one stored string: the action still receives the
              `dimensions` text it has always parsed, so nothing server-side
              or in the DB changes. */}
          <span className="flex items-center gap-2">
            <input
              className="studio-input w-full"
              name="widthCm"
              type="number"
              min={1}
              step={1}
              required={!artwork}
              value={width}
              aria-label="Width in centimetres"
              placeholder="91"
              onChange={(e) => setWidth(e.target.value)}
            />
            <span aria-hidden className="text-studio-muted">×</span>
            <input
              className="studio-input w-full"
              name="heightCm"
              type="number"
              min={1}
              step={1}
              required={!artwork}
              value={height}
              aria-label="Height in centimetres"
              placeholder="122"
              onChange={(e) => setHeight(e.target.value)}
            />
          </span>
          <input
            type="hidden"
            name="dimensions"
            value={width && height ? `${width} x ${height} cm` : keptDimensions}
          />
          <FieldError errors={fieldErrors} name="dimensions" />
        </label>
        <label className="text-studio-ink flex flex-col gap-2 text-sm font-medium">
          Availability
          <select
            className="studio-input"
            name="status"
            defaultValue={artwork?.status ?? "available"}
          >
            <option value="available">Available</option>
            <option value="reserved">Reserved</option>
            <option value="sold">Sold</option>
          </select>
        </label>
      </div>
      <div className="grid gap-5 md:grid-cols-2">
        <label className="text-studio-ink flex flex-col gap-2 text-sm font-medium">
          Weight (grams, optional)
          <input className="studio-input" {...fieldProps(fieldErrors, "weightGrams")} type="number" min={1} step={1} defaultValue={artwork?.weightGrams ?? undefined} />
          <FieldError errors={fieldErrors} name="weightGrams" />
        </label>
        <label className="text-studio-ink flex flex-col gap-2 text-sm font-medium">
          Condition (optional)
          <select className="studio-input" name="condition" defaultValue={artwork?.condition ?? ""}>
            <option value="">Not set</option>
            <option value="new">New</option>
            <option value="excellent">Excellent</option>
            <option value="good">Good</option>
            <option value="fair">Fair</option>
          </select>
        </label>
        <label className="text-studio-ink flex flex-col gap-2 text-sm font-medium">
          Edition size (optional)
          <input className="studio-input" {...fieldProps(fieldErrors, "editionSize")} type="number" min={1} step={1} defaultValue={artwork?.editionSize ?? undefined} />
          <FieldError errors={fieldErrors} name="editionSize" />
        </label>
        <label className="text-studio-ink flex flex-col gap-2 text-sm font-medium">
          Edition number (optional)
          <input className="studio-input" {...fieldProps(fieldErrors, "editionNumber")} type="number" min={1} step={1} defaultValue={artwork?.editionNumber ?? undefined} />
          <FieldError errors={fieldErrors} name="editionNumber" />
        </label>
      </div>
      <label className="text-studio-ink flex items-center gap-2 text-sm font-medium">
        <input type="checkbox" name="isSigned" defaultChecked={artwork?.isSigned ?? false} />
        Signed by the artist
      </label>
      <label className="text-studio-ink flex items-center gap-2 text-sm font-medium">
        <input type="checkbox" name="exhibitionOptIn" defaultChecked={artwork?.exhibitionOptIn ?? true} />
        Allow this work to be shown in exhibitions
      </label>
      <label className="text-studio-ink flex flex-col gap-2 text-sm font-medium">
        Category
        <select className="studio-input" name="category" defaultValue={artwork?.category ?? ""}>
          <option value="">Not set</option>
          {ARTWORK_CATEGORIES.map((c) => (
            <option key={c} value={c}>
              {categoryLabel(c)}
            </option>
          ))}
        </select>
      </label>
      <label className="text-studio-ink flex flex-col gap-2 text-sm font-medium">
        Price (₹) *
        <input
          className="studio-input"
          {...fieldProps(fieldErrors, "price")}
          type="number"
          min={minArtworkPricePaise(artwork?.isTestListing) / 100}
          max={MAX_ARTWORK_PRICE_PAISE / 100}
          step="any"
          required={!artwork}
          defaultValue={artwork?.pricePaise != null ? artwork.pricePaise / 100 : undefined}
          placeholder="10000"
        />
        <FieldError errors={fieldErrors} name="price" />
      </label>
      <label className="text-studio-ink flex flex-col gap-2 text-sm font-medium">
        Artwork note
        <textarea
          className="studio-input min-h-28 resize-y"
          {...fieldProps(fieldErrors, "description")}
          defaultValue={artwork?.description ?? undefined}
          placeholder="A short statement, process note, or story behind this work."
        />
        <FieldError errors={fieldErrors} name="description" />
      </label>
      <label className="border-studio-border bg-studio-bg text-studio-ink flex items-start gap-3 rounded-xl border p-4 text-sm">
        <input
          className="mt-0.5 size-4 accent-[var(--studio-accent)]"
          type="checkbox"
          name="isPublic"
          defaultChecked={artwork?.isPublic ?? true}
        />
        <span>
          <span className="font-medium">Show on my public ArtWall profile</span>
          <span className="text-studio-muted mt-1 block text-xs leading-5">
            You can publish the profile later; this decides whether this work
            appears there.
          </span>
        </span>
      </label>
      {!artwork?.isPublic && (
        <label className="border-studio-border bg-studio-bg text-studio-ink flex items-start gap-3 rounded-xl border p-4 text-sm">
          <input
            className="mt-0.5 size-4 accent-[var(--studio-accent)]"
            type="checkbox"
            name="declarationAccepted"
          />
          <span>
            <span className="font-medium">{DECLARATION_TEXT}</span>
            <span className="text-studio-muted mt-1 block text-xs leading-5">
              Needed only when this work is shown publicly.
            </span>
            <FieldError errors={fieldErrors} name="declarationAccepted" />
          </span>
        </label>
      )}
      {error && (
        <p role="alert" className="text-destructive text-sm">
          {error}
        </p>
      )}
      <button className="studio-button" disabled={pending}>
        {pending ? "Saving…" : artwork ? "Save changes" : "Save artwork"}
      </button>
    </form>
  );
}
