// pdf.js lokal gebündelt, eigener Chunk: geladen erst mit der ersten PDF. Der Worker zerlegt die Datei, gezeichnet
// wird im Fenster. Zeichentabellen, Grundschriften und Bilddecoder liegen als Dateien unter `pdfjs/` neben der Seite
// (`scripts/pdf-assets.mjs`) und werden vom Fenster aus geholt, nicht vom Worker.
import * as pdfjs from 'pdfjs-dist'
import PdfWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?worker'

pdfjs.GlobalWorkerOptions.workerPort = new PdfWorker()

const asset = (dir: string): string => new URL(`pdfjs/${dir}/`, document.baseURI).href

export function openPdf(data: Uint8Array): pdfjs.PDFDocumentLoadingTask {
  return pdfjs.getDocument({
    data,
    cMapUrl: asset('cmaps'),
    standardFontDataUrl: asset('standard_fonts'),
    wasmUrl: asset('wasm'),
    iccUrl: asset('iccs'),
    useWorkerFetch: false,
    // Skripte und Formulare einer PDF laufen nie.
    enableXfa: false,
  })
}

export { pdfjs }
