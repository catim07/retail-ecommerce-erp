/**
 * Shared export utilities for generating professional PDF and Word documents
 * for Import Orders and Receiving Orders.
 */
import jsPDF from 'jspdf';
import html2canvas from 'html2canvas-pro';
import {
  Document, Packer, Paragraph, Table, TableRow, TableCell,
  TextRun, HeadingLevel, AlignmentType, WidthType, ShadingType
} from 'docx';
import { saveAs } from 'file-saver';

// ─── Formatting helpers ───
const fmtCurrency = (v: number) => Number(v || 0).toLocaleString('vi-VN') + ' đ';
const fmtDate = (d: any) => d ? new Date(d).toLocaleDateString('vi-VN') : '—';
const fmtDateTime = (d: any) => d ? new Date(d).toLocaleString('vi-VN') : '—';

const STATUS_LABELS: Record<string, string> = {
  draft: 'Nháp', ordered: 'Đã đặt', partially_received: 'Nhận một phần',
  received: 'Đã nhận', cancelled: 'Đã hủy', confirmed: 'Đã xác nhận',
};
const statusText = (s: string) => STATUS_LABELS[s] || s || '—';

// ─── PDF Export Helper using html2canvas-pro ───────────────────────
async function generatePdfFromHtml(htmlContent: string, fileName: string) {
  const container = document.createElement('div');
  container.style.position = 'absolute';
  container.style.left = '-9999px';
  container.style.top = '-9999px';
  container.style.width = '800px';
  container.innerHTML = htmlContent;
  document.body.appendChild(container);

  try {
    // Wait for text and styling rendering
    await new Promise(resolve => setTimeout(resolve, 150));

    const canvas = await html2canvas(container, {
      scale: 2,
      useCORS: true,
      logging: false,
      backgroundColor: '#ffffff'
    });

    const imgData = canvas.toDataURL('image/png');
    const pdf = new jsPDF('p', 'mm', 'a4');
    
    const imgWidth = 210; // A4 width in mm
    const pageHeight = 295; // A4 height in mm
    const imgHeight = (canvas.height * imgWidth) / canvas.width;
    let heightLeft = imgHeight;
    let position = 0;

    pdf.addImage(imgData, 'PNG', 0, position, imgWidth, imgHeight);
    heightLeft -= pageHeight;

    while (heightLeft >= 0) {
      position = heightLeft - imgHeight;
      pdf.addPage();
      pdf.addImage(imgData, 'PNG', 0, position, imgWidth, imgHeight);
      heightLeft -= pageHeight;
    }

    pdf.save(fileName);
  } finally {
    document.body.removeChild(container);
  }
}

// ──────────── IMPORT ORDER PDF ────────────
export async function exportImportOrderPDF(order: any) {
  const items = order.items || [];
  const htmlContent = `
    <div style="padding: 40px; width: 800px; font-family: 'Segoe UI', Roboto, 'Helvetica Neue', sans-serif; color: #1e293b; background: white; line-height: 1.5; box-sizing: border-box;">
      <!-- Header -->
      <div style="display: flex; justify-content: space-between; align-items: center; border-bottom: 3px solid #dc3545; padding-bottom: 15px; margin-bottom: 25px;">
        <div>
          <h1 style="color: #dc3545; margin: 0; font-size: 26px; font-weight: 800; letter-spacing: 0.5px;">LOTTE MART</h1>
          <p style="margin: 4px 0 0 0; font-size: 11px; color: #64748b; font-style: italic;">Lotte Mart Vietnam — Modern Supermarket Chain</p>
        </div>
        <div style="text-align: right;">
          <h2 style="margin: 0; font-size: 18px; color: #334155; font-weight: 700; text-transform: uppercase; letter-spacing: 0.5px;">Đơn Nhập Hàng / Import Order</h2>
        </div>
      </div>
      
      <!-- Info Grid -->
      <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 20px; margin-bottom: 25px; font-size: 13px;">
        <div style="display: flex; flex-direction: column; gap: 8px;">
          <div><strong style="color: #475569; width: 110px; display: inline-block;">Mã đơn:</strong> <span style="font-family: monospace; background: #f1f5f9; padding: 2px 6px; border-radius: 4px; font-weight: 600;">${order.order_code || '—'}</span></div>
          <div><strong style="color: #475569; width: 110px; display: inline-block;">Nhà cung cấp:</strong> <span style="font-weight: 600;">${order.supplier_id?.name || '—'}</span></div>
          <div><strong style="color: #475569; width: 110px; display: inline-block;">Chi nhánh:</strong> <span>${typeof order.branch_id === 'object' ? order.branch_id?.name : String(order.branch_id || '—')}</span></div>
        </div>
        <div style="display: flex; flex-direction: column; gap: 8px;">
          <div><strong style="color: #475569; width: 110px; display: inline-block;">Trạng thái:</strong> <span style="background: #fef3c7; color: #92400e; padding: 2px 8px; border-radius: 9999px; font-weight: 600; font-size: 11px;">${statusText(order.status)}</span></div>
          <div><strong style="color: #475569; width: 110px; display: inline-block;">Ngày tạo:</strong> <span>${fmtDateTime(order.createdAt || order.created_at)}</span></div>
          <div><strong style="color: #475569; width: 110px; display: inline-block;">Ngày dự kiến:</strong> <span>${fmtDate(order.expected_date)}</span></div>
        </div>
      </div>

      <!-- Note -->
      ${order.note ? `
      <div style="background: #f8fafc; border-left: 4px solid #cbd5e1; padding: 12px; margin-bottom: 25px; font-size: 13px; border-radius: 0 4px 4px 0;">
        <strong style="color: #475569; display: block; margin-bottom: 4px;">Ghi chú:</strong>
        <span style="color: #334155;">${order.note}</span>
      </div>
      ` : ''}

      <!-- Items Table -->
      <table style="width: 100%; border-collapse: collapse; margin-bottom: 25px; font-size: 12px; text-align: left;">
        <thead>
          <tr style="background: #f8fafc; border-bottom: 2px solid #cbd5e1; color: #475569;">
            <th style="padding: 10px 8px; width: 40px; font-weight: 700;">#</th>
            <th style="padding: 10px 8px; font-weight: 700;">Sản phẩm</th>
            <th style="padding: 10px 8px; width: 80px; text-align: center; font-weight: 700;">SL Đặt</th>
            <th style="padding: 10px 8px; width: 80px; text-align: center; font-weight: 700;">SL Nhận</th>
            <th style="padding: 10px 8px; width: 120px; text-align: right; font-weight: 700;">Đơn giá</th>
            <th style="padding: 10px 8px; width: 130px; text-align: right; font-weight: 700;">Thành tiền</th>
          </tr>
        </thead>
        <tbody>
          ${items.map((item: any, idx: number) => `
          <tr style="border-bottom: 1px solid #e2e8f0; color: #334155;">
            <td style="padding: 10px 8px;">${idx + 1}</td>
            <td style="padding: 10px 8px; font-weight: 500; word-break: break-all;">${item.product_name || item.product_id || '—'}</td>
            <td style="padding: 10px 8px; text-align: center;">${item.quantity_ordered || 0}</td>
            <td style="padding: 10px 8px; text-align: center;">${item.quantity_received || 0}</td>
            <td style="padding: 10px 8px; text-align: right;">${fmtCurrency(item.unit_cost || 0)}</td>
            <td style="padding: 10px 8px; text-align: right; font-weight: 600;">${fmtCurrency((item.quantity_ordered || 0) * (item.unit_cost || 0))}</td>
          </tr>
          `).join('')}
        </tbody>
      </table>

      <!-- Total Summary -->
      <div style="display: flex; justify-content: flex-end; margin-bottom: 35px;">
        <table style="width: 250px; font-size: 13px; border-collapse: collapse;">
          <tr style="border-top: 2px solid #cbd5e1;">
            <td style="padding: 10px 0; font-weight: 700; color: #1e293b;">TỔNG CỘNG:</td>
            <td style="padding: 10px 0; text-align: right; font-weight: 800; color: #dc3545; font-size: 15px;">${fmtCurrency(order.total_amount || 0)}</td>
          </tr>
        </table>
      </div>

      <!-- Footer -->
      <div style="border-top: 1px solid #e2e8f0; padding-top: 15px; text-align: center; font-size: 11px; color: #94a3b8; font-style: italic;">
        Xuất bởi hệ thống Lotte Mart — ${fmtDateTime(new Date())}
      </div>
    </div>
  `;
  const fileName = `Don_nhap_${order.order_code || 'unknown'}_${new Date().toISOString().split('T')[0]}.pdf`;
  await generatePdfFromHtml(htmlContent, fileName);
  return fileName;
}

// ──────────── IMPORT ORDER WORD ────────────
export async function exportImportOrderWord(order: any) {
  const items = order.items || [];

  const headerRow = new TableRow({
    tableHeader: true,
    children: ['#', 'San pham', 'SL Dat', 'SL Nhan', 'Don gia', 'Thanh tien'].map(label =>
      new TableCell({
        shading: { type: ShadingType.SOLID, color: 'F8F9FA' },
        children: [new Paragraph({ children: [new TextRun({ text: label, bold: true, size: 18, font: 'Calibri' })] })],
      })
    ),
  });

  const dataRows = items.map((item: any, idx: number) =>
    new TableRow({
      children: [
        String(idx + 1),
        String(item.product_name || item.product_id || '—'),
        String(item.quantity_ordered || 0),
        String(item.quantity_received || 0),
        fmtCurrency(item.unit_cost || 0),
        fmtCurrency((item.quantity_ordered || 0) * (item.unit_cost || 0)),
      ].map(text =>
        new TableCell({ children: [new Paragraph({ children: [new TextRun({ text, size: 18, font: 'Calibri' })] })] })
      ),
    })
  );

  const doc = new Document({
    sections: [{
      properties: {},
      children: [
        new Paragraph({ children: [new TextRun({ text: 'LOTTE MART', bold: true, size: 36, font: 'Calibri', color: 'DC3545' })] }),
        new Paragraph({ children: [new TextRun({ text: 'Lotte Mart Vietnam — Modern Supermarket Chain', size: 18, font: 'Calibri', italics: true, color: '666666' })] }),
        new Paragraph({ text: '' }),
        new Paragraph({ text: 'DON NHAP HANG / IMPORT ORDER', heading: HeadingLevel.HEADING_1 }),
        new Paragraph({ text: '' }),
        ...[
          ['Ma don', order.order_code || '—'],
          ['Nha cung cap', order.supplier_id?.name || '—'],
          ['Chi nhanh', typeof order.branch_id === 'object' ? order.branch_id?.name : String(order.branch_id || '—')],
          ['Trang thai', statusText(order.status)],
          ['Ngay tao', fmtDateTime(order.createdAt || order.created_at)],
          ['Ngay du kien nhan', fmtDate(order.expected_date)],
          ['Ghi chu', order.note || '—'],
        ].map(([label, value]) =>
          new Paragraph({
            spacing: { after: 60 },
            children: [
              new TextRun({ text: `${label}: `, bold: true, size: 20, font: 'Calibri' }),
              new TextRun({ text: value as string, size: 20, font: 'Calibri' }),
            ],
          })
        ),
        new Paragraph({ text: '' }),
        new Paragraph({ children: [new TextRun({ text: 'Chi tiet san pham', bold: true, size: 22, font: 'Calibri' })] }),
        new Table({
          width: { size: 100, type: WidthType.PERCENTAGE },
          rows: [headerRow, ...dataRows],
        }),
        new Paragraph({ text: '' }),
        new Paragraph({
          alignment: AlignmentType.RIGHT,
          children: [
            new TextRun({ text: 'TONG CONG: ', bold: true, size: 22, font: 'Calibri' }),
            new TextRun({ text: fmtCurrency(order.total_amount || 0), bold: true, size: 22, font: 'Calibri', color: 'DC3545' }),
          ],
        }),
        new Paragraph({ text: '' }),
        new Paragraph({
          children: [new TextRun({ text: `Xuat boi he thong Lotte Mart — ${fmtDateTime(new Date())}`, size: 16, font: 'Calibri', color: '999999', italics: true })],
        }),
      ],
    }],
  });

  const blob = await Packer.toBlob(doc);
  const fileName = `Don_nhap_${order.order_code || 'unknown'}_${new Date().toISOString().split('T')[0]}.docx`;
  saveAs(blob, fileName);
  return fileName;
}

// ──────────── IMPORT RECEIPT PDF ────────────
export async function exportImportReceiptPDF(receipt: any) {
  const items = receipt.items || [];
  const htmlContent = `
    <div style="padding: 40px; width: 800px; font-family: 'Segoe UI', Roboto, 'Helvetica Neue', sans-serif; color: #1e293b; background: white; line-height: 1.5; box-sizing: border-box;">
      <!-- Header -->
      <div style="display: flex; justify-content: space-between; align-items: center; border-bottom: 3px solid #dc3545; padding-bottom: 15px; margin-bottom: 25px;">
        <div>
          <h1 style="color: #dc3545; margin: 0; font-size: 26px; font-weight: 800; letter-spacing: 0.5px;">LOTTE MART</h1>
          <p style="margin: 4px 0 0 0; font-size: 11px; color: #64748b; font-style: italic;">Lotte Mart Vietnam — Modern Supermarket Chain</p>
        </div>
        <div style="text-align: right;">
          <h2 style="margin: 0; font-size: 18px; color: #334155; font-weight: 700; text-transform: uppercase; letter-spacing: 0.5px;">Phiếu Nhận Hàng / Goods Receipt</h2>
        </div>
      </div>
      
      <!-- Info Grid -->
      <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 20px; margin-bottom: 25px; font-size: 13px;">
        <div style="display: flex; flex-direction: column; gap: 8px;">
          <div><strong style="color: #475569; width: 150px; display: inline-block;">Mã phiếu:</strong> <span style="font-family: monospace; background: #f1f5f9; padding: 2px 6px; border-radius: 4px; font-weight: 600;">${receipt.receipt_code || '—'}</span></div>
          <div><strong style="color: #475569; width: 150px; display: inline-block;">Đơn nhập liên quan:</strong> <span style="font-family: monospace; background: #f1f5f9; padding: 2px 6px; border-radius: 4px;">${receipt.import_order_id?.order_code || '—'}</span></div>
          <div><strong style="color: #475569; width: 150px; display: inline-block;">Nhà cung cấp:</strong> <span style="font-weight: 600;">${receipt.supplier_id?.name || '—'}</span></div>
          <div><strong style="color: #475569; width: 150px; display: inline-block;">Chi nhánh:</strong> <span>${typeof receipt.branch_id === 'object' ? receipt.branch_id?.name : String(receipt.branch_id || '—')}</span></div>
        </div>
        <div style="display: flex; flex-direction: column; gap: 8px;">
          <div><strong style="color: #475569; width: 110px; display: inline-block;">Trạng thái:</strong> <span style="background: #dcfce7; color: #166534; padding: 2px 8px; border-radius: 9999px; font-weight: 600; font-size: 11px;">${statusText(receipt.status)}</span></div>
          <div><strong style="color: #475569; width: 110px; display: inline-block;">Ngày nhận:</strong> <span>${fmtDate(receipt.received_date)}</span></div>
          <div><strong style="color: #475569; width: 110px; display: inline-block;">Người nhận:</strong> <span>${receipt.received_by?.full_name || receipt.received_by || '—'}</span></div>
        </div>
      </div>

      <!-- Note -->
      ${receipt.note ? `
      <div style="background: #f8fafc; border-left: 4px solid #cbd5e1; padding: 12px; margin-bottom: 25px; font-size: 13px; border-radius: 0 4px 4px 0;">
        <strong style="color: #475569; display: block; margin-bottom: 4px;">Ghi chú:</strong>
        <span style="color: #334155;">${receipt.note}</span>
      </div>
      ` : ''}

      <!-- Items Table -->
      <table style="width: 100%; border-collapse: collapse; margin-bottom: 25px; font-size: 12px; text-align: left;">
        <thead>
          <tr style="background: #f8fafc; border-bottom: 2px solid #cbd5e1; color: #475569;">
            <th style="padding: 10px 8px; width: 40px; font-weight: 700;">#</th>
            <th style="padding: 10px 8px; font-weight: 700;">Sản phẩm</th>
            <th style="padding: 10px 8px; width: 80px; text-align: center; font-weight: 700;">SL Nhận</th>
            <th style="padding: 10px 8px; width: 110px; text-align: right; font-weight: 700;">Đơn giá</th>
            <th style="padding: 10px 8px; width: 110px; text-align: right; font-weight: 700;">Thành tiền</th>
            <th style="padding: 10px 8px; width: 100px; font-weight: 700;">Lô SX</th>
            <th style="padding: 10px 8px; width: 90px; font-weight: 700;">HSD</th>
          </tr>
        </thead>
        <tbody>
          ${items.map((item: any, idx: number) => `
          <tr style="border-bottom: 1px solid #e2e8f0; color: #334155;">
            <td style="padding: 10px 8px;">${idx + 1}</td>
            <td style="padding: 10px 8px; font-weight: 500; word-break: break-all;">${item.product_name || item.product_id || '—'}</td>
            <td style="padding: 10px 8px; text-align: center;">${item.quantity_received || 0}</td>
            <td style="padding: 10px 8px; text-align: right;">${fmtCurrency(item.unit_cost || 0)}</td>
            <td style="padding: 10px 8px; text-align: right; font-weight: 600;">${fmtCurrency((item.quantity_received || 0) * (item.unit_cost || 0))}</td>
            <td style="padding: 10px 8px; font-family: monospace;">${item.batch_code || '—'}</td>
            <td style="padding: 10px 8px;">${item.expiry_date ? fmtDate(item.expiry_date) : '—'}</td>
          </tr>
          `).join('')}
        </tbody>
      </table>

      <!-- Total Summary -->
      <div style="display: flex; justify-content: flex-end; margin-bottom: 35px;">
        <table style="width: 250px; font-size: 13px; border-collapse: collapse;">
          <tr style="border-top: 2px solid #cbd5e1;">
            <td style="padding: 10px 0; font-weight: 700; color: #1e293b;">TỔNG CỘNG:</td>
            <td style="padding: 10px 0; text-align: right; font-weight: 800; color: #dc3545; font-size: 15px;">${fmtCurrency(receipt.total_amount || 0)}</td>
          </tr>
        </table>
      </div>

      <!-- Footer -->
      <div style="border-top: 1px solid #e2e8f0; padding-top: 15px; text-align: center; font-size: 11px; color: #94a3b8; font-style: italic;">
        Xuất bởi hệ thống Lotte Mart — ${fmtDateTime(new Date())}
      </div>
    </div>
  `;
  const fileName = `Phieu_nhan_${receipt.receipt_code || 'unknown'}_${new Date().toISOString().split('T')[0]}.pdf`;
  await generatePdfFromHtml(htmlContent, fileName);
  return fileName;
}

// ──────────── IMPORT RECEIPT WORD ────────────
export async function exportImportReceiptWord(receipt: any) {
  const items = receipt.items || [];

  const headerRow = new TableRow({
    tableHeader: true,
    children: ['#', 'San pham', 'SL Nhan', 'Don gia', 'Thanh tien', 'Lo SX', 'HSD'].map(label =>
      new TableCell({
        shading: { type: ShadingType.SOLID, color: 'F8F9FA' },
        children: [new Paragraph({ children: [new TextRun({ text: label, bold: true, size: 18, font: 'Calibri' })] })],
      })
    ),
  });

  const dataRows = items.map((item: any, idx: number) =>
    new TableRow({
      children: [
        String(idx + 1),
        String(item.product_name || item.product_id || '—'),
        String(item.quantity_received || 0),
        fmtCurrency(item.unit_cost || 0),
        fmtCurrency((item.quantity_received || 0) * (item.unit_cost || 0)),
        String(item.batch_code || '—'),
        item.expiry_date ? fmtDate(item.expiry_date) : '—',
      ].map(text =>
        new TableCell({ children: [new Paragraph({ children: [new TextRun({ text, size: 18, font: 'Calibri' })] })] })
      ),
    })
  );

  const doc = new Document({
    sections: [{
      properties: {},
      children: [
        new Paragraph({ children: [new TextRun({ text: 'LOTTE MART', bold: true, size: 36, font: 'Calibri', color: 'DC3545' })] }),
        new Paragraph({ children: [new TextRun({ text: 'Lotte Mart Vietnam — Modern Supermarket Chain', size: 18, font: 'Calibri', italics: true, color: '666666' })] }),
        new Paragraph({ text: '' }),
        new Paragraph({ text: 'PHIEU NHAN HANG / GOODS RECEIPT', heading: HeadingLevel.HEADING_1 }),
        new Paragraph({ text: '' }),
        ...[
          ['Ma phieu', receipt.receipt_code || '—'],
          ['Don nhap lien quan', receipt.import_order_id?.order_code || '—'],
          ['Nha cung cap', receipt.supplier_id?.name || '—'],
          ['Chi nhanh', typeof receipt.branch_id === 'object' ? receipt.branch_id?.name : String(receipt.branch_id || '—')],
          ['Trang thai', statusText(receipt.status)],
          ['Ngay nhan hang', fmtDate(receipt.received_date)],
          ['Nguoi nhan', receipt.received_by?.full_name || receipt.received_by || '—'],
          ['Ghi chu', receipt.note || '—'],
        ].map(([label, value]) =>
          new Paragraph({
            spacing: { after: 60 },
            children: [
              new TextRun({ text: `${label}: `, bold: true, size: 20, font: 'Calibri' }),
              new TextRun({ text: value as string, size: 20, font: 'Calibri' }),
            ],
          })
        ),
        new Paragraph({ text: '' }),
        new Paragraph({ children: [new TextRun({ text: 'San pham da nhan', bold: true, size: 22, font: 'Calibri' })] }),
        new Table({
          width: { size: 100, type: WidthType.PERCENTAGE },
          rows: [headerRow, ...dataRows],
        }),
        new Paragraph({ text: '' }),
        new Paragraph({
          alignment: AlignmentType.RIGHT,
          children: [
            new TextRun({ text: 'TONG CONG: ', bold: true, size: 22, font: 'Calibri' }),
            new TextRun({ text: fmtCurrency(receipt.total_amount || 0), bold: true, size: 22, font: 'Calibri', color: 'DC3545' }),
          ],
        }),
        new Paragraph({ text: '' }),
        new Paragraph({
          children: [new TextRun({ text: `Xuat boi he thong Lotte Mart — ${fmtDateTime(new Date())}`, size: 16, font: 'Calibri', color: '999999', italics: true })],
        }),
      ],
    }],
  });

  const blob = await Packer.toBlob(doc);
  const fileName = `Phieu_nhan_${receipt.receipt_code || 'unknown'}_${new Date().toISOString().split('T')[0]}.docx`;
  saveAs(blob, fileName);
  return fileName;
}
