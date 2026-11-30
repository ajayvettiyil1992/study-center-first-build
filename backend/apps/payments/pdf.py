"""Invoice PDF rendering with ReportLab (pure Python; no system libraries needed)."""

from io import BytesIO

from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import getSampleStyleSheet
from reportlab.lib.units import mm
from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

from .models import Invoice


def render_invoice(invoice: Invoice) -> bytes:
    buf = BytesIO()
    doc = SimpleDocTemplate(buf, pagesize=A4, leftMargin=18 * mm, rightMargin=18 * mm, topMargin=18 * mm,
                            bottomMargin=18 * mm, title=f"Invoice {invoice.number}")
    styles = getSampleStyleSheet()
    small = styles["Normal"].clone("small", fontSize=9, leading=12)
    seller, buyer, cur = invoice.seller, invoice.billed_to, invoice.currency
    p = invoice.payment
    story = [
        Paragraph(f"<b>{seller.get('name', '')}</b>", styles["Title"]),
        Paragraph("<br/>".join(x for x in [seller.get("branch", ""), seller.get("address", ""),
                                           seller.get("email", ""), seller.get("phone", ""),
                                           f"Tax ID: {seller['tax_id']}" if seller.get("tax_id") else ""] if x),
                  small),
        Spacer(1, 8 * mm),
        Table([
            [Paragraph("<b>Invoice</b>", styles["Heading2"]), ""],
            ["Invoice number", invoice.number],
            ["Issued", invoice.issued_at.strftime("%d %b %Y %H:%M UTC")],
            ["Payment reference", p.reference],
            ["Payment method", f"{p.get_method_display()} ({p.gateway})"],
            ["Billed to", f"{buyer.get('name', '')} · {buyer.get('email', '')}"],
        ], colWidths=[45 * mm, 120 * mm], style=TableStyle([("FONTSIZE", (0, 1), (-1, -1), 9)])),
        Spacer(1, 6 * mm),
    ]
    rows = [["Description", "Qty", "Unit price", "Amount", "Tax"]]
    for line in invoice.lines:
        rows.append([Paragraph(str(line.get("description", "")), small), str(line.get("quantity", 1)),
                     str(line.get("unit_price", "")), str(line.get("amount", "")), str(line.get("tax", "0.00"))])
    rows += [["", "", "Subtotal", f"{invoice.subtotal}", ""],
             ["", "", "Discount", f"-{invoice.discount}", ""],
             ["", "", "Tax", f"{invoice.tax}", ""],
             ["", "", "Total", f"{cur} {invoice.total}", ""]]
    table = Table(rows, colWidths=[85 * mm, 15 * mm, 25 * mm, 25 * mm, 20 * mm], repeatRows=1)
    table.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#0f172a")),
        ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
        ("FONTSIZE", (0, 0), (-1, -1), 9),
        ("ALIGN", (1, 0), (-1, -1), "RIGHT"),
        ("LINEBELOW", (0, 0), (-1, -5), 0.25, colors.HexColor("#cbd5e1")),
        ("FONTNAME", (2, -1), (-1, -1), "Helvetica-Bold"),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
    ]))
    story += [table, Spacer(1, 8 * mm)]
    if p.refunded_amount:
        story.append(Paragraph(f"Refunded: {cur} {p.refunded_amount}", small))
    story.append(Paragraph("This is a computer-generated invoice.", small))
    doc.build(story)
    return buf.getvalue()
