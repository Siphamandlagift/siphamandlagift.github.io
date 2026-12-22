import { ChangeDetectionStrategy, Component, ElementRef, EventEmitter, Input, OnChanges, OnDestroy, Output, SimpleChanges, ViewChild } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormControl, ReactiveFormsModule } from '@angular/forms';

// BarcodeDetector is a newer Web API (Chromium-based browsers only, as of this writing) not yet
// part of TypeScript's bundled DOM lib — a minimal ambient declaration for just the surface this
// component uses, rather than reaching for `any`.
declare global {
  interface BarcodeDetectorOptions {
    formats?: string[];
  }
  interface DetectedBarcode {
    rawValue: string;
  }
  class BarcodeDetector {
    constructor(options?: BarcodeDetectorOptions);
    detect(image: CanvasImageSource): Promise<DetectedBarcode[]>;
  }
}

// Library cataloguing's "read barcodes" feature: scans a barcode with the device camera and
// emits its raw value for the caller to look up against its own in-memory catalog (see
// admin-profile.component.ts's onBarcodeScanned) — this component has no idea what a "library
// resource" is, it only reads barcodes. Falls back to a manual text entry when the camera API
// isn't supported, or the admin declines/doesn't have camera access, so the feature still works
// everywhere, just without the camera shortcut.
@Component({
  selector: 'library-barcode-scanner',
  imports: [CommonModule, ReactiveFormsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (open) {
      <div class="barcode-scanner-backdrop" (click)="close()">
        <div class="barcode-scanner-card" role="dialog" aria-modal="true" aria-label="Scan a barcode" (click)="$event.stopPropagation()">
          <div class="barcode-scanner-header">
            <h2>Scan Barcode</h2>
            <button type="button" class="barcode-scanner-close" (click)="close()" aria-label="Close">✕</button>
          </div>

          @if (cameraSupported && !cameraError) {
            <video #video class="barcode-scanner-video" muted playsinline></video>
            <p class="barcode-scanner-hint">Point the camera at a barcode.</p>
          } @else {
            <p class="barcode-scanner-hint">{{ cameraError || "Camera scanning isn't supported in this browser." }}</p>
          }

          @if (feedback) {
            <p class="barcode-scanner-feedback">{{ feedback }}</p>
          }

          <form class="barcode-scanner-manual" (ngSubmit)="submitManualBarcode()">
            <input type="text" [formControl]="manualBarcodeControl" placeholder="Or type the barcode" />
            <button type="submit" [disabled]="!manualBarcodeControl.value.trim()">Find</button>
          </form>
        </div>
      </div>
    }
  `,
  styles: [`
    :host {
      display: contents;
    }

    .barcode-scanner-backdrop {
      position: fixed;
      inset: 0;
      z-index: 500;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 1rem;
      background: rgba(15, 23, 42, 0.45);
    }

    .barcode-scanner-card {
      width: min(100%, 26rem);
      display: grid;
      gap: 0.75rem;
      padding: 1.25rem;
      border-radius: 16px;
      background: #fff;
      box-shadow: 0 24px 60px rgba(15, 23, 42, 0.28);
    }

    .barcode-scanner-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
    }

    .barcode-scanner-header h2 {
      margin: 0;
      font-size: 1.05rem;
      font-weight: 800;
      color: #0f172a;
    }

    .barcode-scanner-close {
      border: none;
      background: transparent;
      font-size: 1rem;
      cursor: pointer;
      color: #64748b;
    }

    .barcode-scanner-video {
      width: 100%;
      max-height: 16rem;
      border-radius: 10px;
      background: #0f172a;
      object-fit: cover;
    }

    .barcode-scanner-hint {
      margin: 0;
      font-size: 0.85rem;
      color: #64748b;
      text-align: center;
    }

    .barcode-scanner-feedback {
      margin: 0;
      padding: 0.6rem 0.75rem;
      border-radius: 8px;
      background: #fef2f2;
      color: #b91c1c;
      font-size: 0.85rem;
    }

    .barcode-scanner-manual {
      display: flex;
      gap: 0.5rem;
    }

    .barcode-scanner-manual input {
      flex: 1;
      padding: 0.55rem 0.7rem;
      border: 1px solid #e2e8f0;
      border-radius: 8px;
      font: inherit;
    }

    .barcode-scanner-manual button {
      padding: 0.55rem 1rem;
      border: none;
      border-radius: 8px;
      background: #0f172a;
      color: #fff;
      font-weight: 600;
      cursor: pointer;
    }

    .barcode-scanner-manual button:disabled {
      opacity: 0.5;
      cursor: default;
    }
  `],
})
export class LibraryBarcodeScannerComponent implements OnChanges, OnDestroy {
  @Input() open = false;
  // Set by the caller when a scanned/typed value didn't match anything, so the admin sees why
  // right where they're looking (the scanner, not some far-off toolbar message) and can try again.
  @Input() feedback = '';
  @Output() scanned = new EventEmitter<string>();
  @Output() closed = new EventEmitter<void>();

  @ViewChild('video') private videoRef?: ElementRef<HTMLVideoElement>;

  readonly cameraSupported = typeof BarcodeDetector !== 'undefined' && !!navigator.mediaDevices?.getUserMedia;
  cameraError = '';

  readonly manualBarcodeControl = new FormControl('', { nonNullable: true });

  private stream: MediaStream | null = null;
  private detector: BarcodeDetector | null = null;
  private animationFrame: number | null = null;
  private pauseTimer: ReturnType<typeof setTimeout> | null = null;

  ngOnChanges(changes: SimpleChanges) {
    if (changes['open']) {
      if (this.open) {
        this.manualBarcodeControl.reset('');
        void this.startCamera();
      } else {
        this.stopCamera();
      }
    }
  }

  ngOnDestroy() {
    this.stopCamera();
  }

  private async startCamera() {
    this.cameraError = '';
    if (!this.cameraSupported) {
      return;
    }

    try {
      this.stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
    } catch {
      this.cameraError = 'Could not access the camera. Check your browser permissions, or type the barcode in below.';
      return;
    }

    // By the time getUserMedia resolves, Angular has already rendered this component's own
    // template for the open:true change that triggered startCamera — the <video> element (inside
    // the @if (cameraSupported && !cameraError) branch above) is guaranteed to exist by now.
    const video = this.videoRef?.nativeElement;
    if (!video || !this.stream) {
      return;
    }
    video.srcObject = this.stream;
    void video.play();

    this.detector = new BarcodeDetector({ formats: ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'qr_code'] });
    this.runDetectionLoop();
  }

  private runDetectionLoop() {
    this.animationFrame = requestAnimationFrame(() => void this.detectFrame());
  }

  private async detectFrame() {
    const video = this.videoRef?.nativeElement;
    if (!this.stream || !video || !this.detector) {
      return;
    }

    try {
      const results = await this.detector.detect(video);
      if (results.length > 0) {
        this.scanned.emit(results[0].rawValue);
        // Brief pause before scanning again — without it, one physical barcode held in frame
        // fires dozens of times a second while the admin reads the result.
        this.pauseTimer = setTimeout(() => this.runDetectionLoop(), 1500);
        return;
      }
    } catch {
      // Transient decode errors between frames are normal — keep looping.
    }

    this.runDetectionLoop();
  }

  private stopCamera() {
    if (this.animationFrame !== null) {
      cancelAnimationFrame(this.animationFrame);
      this.animationFrame = null;
    }
    if (this.pauseTimer !== null) {
      clearTimeout(this.pauseTimer);
      this.pauseTimer = null;
    }
    this.stream?.getTracks().forEach((track) => track.stop());
    this.stream = null;
    this.detector = null;
  }

  submitManualBarcode() {
    const value = this.manualBarcodeControl.value.trim();
    if (!value) {
      return;
    }
    this.scanned.emit(value);
    this.manualBarcodeControl.reset('');
  }

  close() {
    this.closed.emit();
  }
}
