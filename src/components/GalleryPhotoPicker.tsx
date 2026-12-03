import React, {useRef, useState} from 'react';
import {AnimatePresence, motion} from 'motion/react';
import {ArrowLeft, ArrowRight, ImagePlus, Loader2, Trash2} from 'lucide-react';
import {uploadGalleryImage, type GalleryUploadFolder} from '../services/firestoreService';
import {ImageWithFallback} from './ImageWithFallback';

interface GalleryPhotoPickerProps {
  label: string;
  helperText?: string;
  folder: GalleryUploadFolder;
  photos: string[];
  onChange: (nextPhotos: string[]) => void;
  maxPhotos?: number;
  disabled?: boolean;
  onError?: (message: string) => void;
  onSuccess?: (message: string) => void;
  aspectClass?: string;
}

export const GalleryPhotoPicker: React.FC<GalleryPhotoPickerProps> = ({
  label,
  helperText,
  folder,
  photos,
  onChange,
  maxPhotos = 1,
  disabled = false,
  onError,
  onSuccess,
  aspectClass = 'aspect-square',
}) => {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [uploadingCount, setUploadingCount] = useState(0);
  const [dragActive, setDragActive] = useState(false);

  const handleFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0 || disabled) return;

    const remainingSlots = maxPhotos === 1 ? 1 : Math.max(0, maxPhotos - photos.length);
    if (remainingSlots <= 0) {
      onError?.(`Maximum ${maxPhotos} gallery photos allowed.`);
      return;
    }

    const selected = Array.from(fileList).slice(0, remainingSlots);
    setUploadingCount(selected.length);

    try {
      const uploadedUrls: string[] = [];
      for (const file of selected) {
        const url = await uploadGalleryImage(file, folder);
        uploadedUrls.push(url);
      }

      if (maxPhotos === 1) {
        onChange(uploadedUrls.slice(0, 1));
      } else {
        onChange([...photos, ...uploadedUrls].slice(0, maxPhotos));
      }
      onSuccess?.(
        uploadedUrls.length === 1
          ? 'Gallery photo uploaded cleanly'
          : `${uploadedUrls.length} gallery photos uploaded`
      );
    } catch (err) {
      onError?.(err instanceof Error ? err.message : 'Unable to upload photo from gallery');
    } finally {
      setUploadingCount(0);
      if (inputRef.current) {
        inputRef.current.value = '';
      }
    }
  };

  const movePhoto = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= photos.length) return;
    const copy = [...photos];
    const [item] = copy.splice(index, 1);
    copy.splice(target, 0, item);
    onChange(copy);
  };

  const removePhoto = (index: number) => {
    onChange(photos.filter((_, i) => i !== index));
  };

  const isBusy = disabled || uploadingCount > 0;

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-semibold">{label}</span>
        {maxPhotos > 1 && (
          <span className="text-[11px] text-light-on-surface-variant dark:text-dark-on-surface-variant tabular-nums">
            {photos.length}/{maxPhotos} photos
          </span>
        )}
      </div>

      {/* Dropzone & Device Gallery File Input */}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          if (!isBusy) setDragActive(true);
        }}
        onDragLeave={() => setDragActive(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragActive(false);
          if (!isBusy) void handleFiles(e.dataTransfer.files);
        }}
        className={`rounded-xl border border-dashed p-3.5 transition-colors flex flex-wrap items-center justify-between gap-3 ${
          dragActive
            ? 'border-light-primary bg-light-primary/5 dark:border-dark-primary dark:bg-dark-primary/10'
            : 'border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container'
        }`}
      >
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-10 h-10 rounded-xl bg-light-primary/10 dark:bg-dark-primary/15 text-light-primary dark:text-dark-primary flex items-center justify-center shrink-0">
            {uploadingCount > 0 ? <Loader2 className="w-5 h-5 animate-spin" /> : <ImagePlus className="w-5 h-5" />}
          </div>
          <div className="min-w-0">
            <p className="text-xs font-semibold truncate">
              {uploadingCount > 0
                ? `Uploading ${uploadingCount} gallery photo${uploadingCount > 1 ? 's' : ''}...`
                : photos.length > 0 && maxPhotos === 1
                ? 'Replace Photo from Device Gallery'
                : 'Choose Photos from Device Gallery'}
            </p>
            <p className="text-[11px] text-light-on-surface-variant dark:text-dark-on-surface-variant truncate">
              {helperText || 'Auto-compressed & EXIF-stripped (JPEG, PNG, WebP, HEIC)'}
            </p>
          </div>
        </div>

        <label
          className={`px-3.5 py-2 rounded-full bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer shrink-0 transition-transform active:scale-95 ${
            isBusy ? 'opacity-60 pointer-events-none' : ''
          }`}
        >
          <ImagePlus className="w-3.5 h-3.5" />
          <span>{maxPhotos > 1 ? 'Add from Gallery' : photos.length > 0 ? 'Change Photo' : 'Select Photo'}</span>
          <input
            ref={inputRef}
            type="file"
            accept="image/*"
            multiple={maxPhotos > 1}
            disabled={isBusy}
            onChange={(e) => void handleFiles(e.target.files)}
            className="hidden"
          />
        </label>
      </div>

      {/* Live Preview Grid */}
      {photos.length > 0 && (
        <div className={`grid gap-2.5 pt-1 ${maxPhotos === 1 ? 'grid-cols-1 max-w-xs' : 'grid-cols-2 sm:grid-cols-4 md:grid-cols-6'}`}>
          <AnimatePresence initial={false}>
            {photos.map((src, idx) => (
              <motion.div
                key={`${src}-${idx}`}
                layout
                initial={{opacity: 0, scale: 0.92}}
                animate={{opacity: 1, scale: 1}}
                exit={{opacity: 0, scale: 0.88}}
                transition={{duration: 0.18}}
                className="relative group rounded-xl overflow-hidden border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface-container-low dark:bg-dark-surface-container"
              >
                <div className={`${aspectClass} w-full overflow-hidden`}>
                  <ImageWithFallback src={src} alt={`Gallery item ${idx + 1}`} className="w-full h-full object-cover" />
                </div>

                {maxPhotos > 1 && idx === 0 && (
                  <span className="absolute top-1.5 left-1.5 px-2 py-0.5 rounded-md bg-light-primary text-light-on-primary text-[10px] font-bold">
                    Cover
                  </span>
                )}

                <div className="flex items-center justify-between gap-1 px-1.5 py-1 bg-light-surface-bright/95 dark:bg-dark-surface-container-low/95 border-t border-light-outline-variant dark:border-dark-outline-variant">
                  {maxPhotos > 1 ? (
                    <div className="flex items-center gap-0.5">
                      <button
                        type="button"
                        disabled={idx === 0 || isBusy}
                        onClick={() => movePhoto(idx, -1)}
                        aria-label="Move photo left"
                        className="p-1 rounded hover:bg-light-surface-container dark:hover:bg-dark-surface-container disabled:opacity-35"
                      >
                        <ArrowLeft className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        disabled={idx === photos.length - 1 || isBusy}
                        onClick={() => movePhoto(idx, 1)}
                        aria-label="Move photo right"
                        className="p-1 rounded hover:bg-light-surface-container dark:hover:bg-dark-surface-container disabled:opacity-35"
                      >
                        <ArrowRight className="w-3 h-3" />
                      </button>
                    </div>
                  ) : (
                    <span className="text-[10px] font-medium text-light-on-surface-variant dark:text-dark-on-surface-variant px-1">
                      Selected
                    </span>
                  )}
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() => removePhoto(idx)}
                    aria-label="Remove photo"
                    className="p-1 rounded text-light-error hover:bg-light-error/10 disabled:opacity-40"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </motion.div>
            ))}
          </AnimatePresence>
        </div>
      )}
    </div>
  );
};
