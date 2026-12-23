import { ChangeDetectionStrategy, Component, EventEmitter, Input, Output } from '@angular/core';
import { CommonModule } from '@angular/common';
import { PdfViewerComponent } from './pdf-viewer.component';

export type LibraryDigitalItemViewerItem = {
  title: string;
  fileUrl: string;
  fileName: string;
  fileType: string;
};

// Digital Repository items are meant to be viewed on the system, not downloaded — so this never
// exposes a direct <a href> to the raw Storage file. A PDF renders through the existing
// PdfViewerComponent with allowDownload=false (same canvas-drawn viewer the course-content player
// already uses — no native browser PDF plugin, no built-in download button); an image renders
// inline with its context menu suppressed, same "best-effort, not a hard guarantee" stance as
// that viewer's own canvas already takes. Anything else has no preview path at all (deliberately
// not falling back to a raw link), so upload is restricted to PDF/image files to match.
@Component({
  selector: 'library-digital-item-viewer',
  standalone: true,
  imports: [CommonModule, PdfViewerComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (open && item) {
      <div class="digital-item-viewer-backdrop" (click)="closed.emit()">
        <section class="digital-item-viewer-modal" role="dialog" aria-modal="true" [attr.aria-label]="item.title" (click)="$event.stopPropagation()">
          <div class="digital-item-viewer-header">
            <h2>{{ item.title }}</h2>
            <button type="button" class="digital-item-viewer-close" (click)="closed.emit()" aria-label="Close preview">✕</button>
          </div>

          <div class="digital-item-viewer-body">
            @if (isPdf()) {
              <pdf-viewer [src]="item.fileUrl" [allowDownload]="false"></pdf-viewer>
            } @else if (isImage()) {
              <img [src]="item.fileUrl" [alt]="item.title" class="digital-item-viewer-image" (contextmenu)="$event.preventDefault()" />
            } @else {
              <p class="digital-item-viewer-unavailable">A preview isn't available for this file type on the system.</p>
            }
          </div>
        </section>
      </div>
    }
  `,
  styles: [`
    :host { display: contents; }

    .digital-item-viewer-backdrop {
      position: fixed;
      inset: 0;
      background: rgba(15, 23, 42, 0.6);
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 1.5rem;
      z-index: 1000;
    }

    .digital-item-viewer-modal {
      width: min(50rem, 100%);
      max-height: min(calc(100vh - 3rem), 44rem);
      display: flex;
      flex-direction: column;
      gap: 0.75rem;
      padding: 1.1rem;
      border-radius: 16px;
      background: #ffffff;
      box-shadow: 0 25px 60px rgba(15, 23, 42, 0.35);
    }

    .digital-item-viewer-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 1rem;
    }

    .digital-item-viewer-header h2 {
      margin: 0;
      font-size: 1rem;
      color: #0f172a;
    }

    .digital-item-viewer-close {
      border: none;
      background: rgba(15, 23, 42, 0.06);
      color: #334155;
      width: 2rem;
      height: 2rem;
      border-radius: 8px;
      cursor: pointer;
      font-size: 0.9rem;
    }

    .digital-item-viewer-close:hover {
      background: rgba(15, 23, 42, 0.12);
    }

    .digital-item-viewer-body {
      flex: 1;
      min-height: 0;
      overflow: auto;
      display: flex;
      align-items: flex-start;
      justify-content: center;
    }

    .digital-item-viewer-image {
      max-width: 100%;
      max-height: 100%;
      border-radius: 10px;
      user-select: none;
    }

    .digital-item-viewer-unavailable {
      padding: 2rem;
      text-align: center;
      color: #64748b;
      font-size: 0.9rem;
    }
  `],
})
export class LibraryDigitalItemViewerComponent {
  @Input() open = false;
  @Input() item: LibraryDigitalItemViewerItem | null = null;
  @Output() closed = new EventEmitter<void>();

  isPdf(): boolean {
    const item = this.item;
    if (!item) {
      return false;
    }
    return item.fileType === 'application/pdf' || /\.pdf$/i.test(item.fileName);
  }

  isImage(): boolean {
    const item = this.item;
    if (!item) {
      return false;
    }
    return item.fileType.startsWith('image/') || /\.(png|jpe?g|gif|webp|bmp)$/i.test(item.fileName);
  }
}
