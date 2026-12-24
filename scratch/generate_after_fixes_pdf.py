import os
from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
from reportlab.lib.units import mm
from reportlab.platypus import SimpleDocTemplate, Paragraph, Spacer, Table, TableStyle, PageBreak

OUTPUT_PATH = os.path.join(os.path.dirname(os.path.dirname(__file__)), "Stocktracker_Security_Audit_Report_After_Fixes.pdf")

NAVY = colors.HexColor("#0F172A")
INDIGO = colors.HexColor("#4F46E5")
SLATE = colors.HexColor("#475569")
LIGHT_BG = colors.HexColor("#F8FAFC")
BORDER = colors.HexColor("#CBD5E1")

def add_page_number(canvas, doc):
    canvas.saveState()
    if doc.page > 1:
        canvas.setFont("Helvetica", 8)
        canvas.setFillColor(SLATE)
        canvas.drawString(18 * mm, 12 * mm, "Stocktracker Security Remediation Report  |  Confidential")
        canvas.drawRightString(A4[0] - 18 * mm, 12 * mm, f"Page {doc.page}")
        canvas.setStrokeColor(BORDER)
        canvas.setLineWidth(0.5)
        canvas.line(18 * mm, 16 * mm, A4[0] - 18 * mm, 16 * mm)
    canvas.restoreState()

def build_styles():
    styles = getSampleStyleSheet()
    styles.add(ParagraphStyle(name="CoverTitle", fontName="Helvetica-Bold", fontSize=24, leading=30, textColor=NAVY, spaceAfter=8))
    styles.add(ParagraphStyle(name="CoverSub", fontName="Helvetica", fontSize=12, leading=17, textColor=INDIGO, spaceAfter=20))
    styles.add(ParagraphStyle(name="SecHead", fontName="Helvetica-Bold", fontSize=13.5, leading=17, textColor=NAVY, spaceBefore=12, spaceAfter=6))
    styles.add(ParagraphStyle(name="Body", fontName="Helvetica", fontSize=9.2, leading=13, textColor=colors.HexColor("#1E293B"), spaceAfter=6))
    styles.add(ParagraphStyle(name="Cell", fontName="Helvetica", fontSize=7.8, leading=10.5, textColor=colors.HexColor("#1E293B")))
    styles.add(ParagraphStyle(name="CellBold", fontName="Helvetica-Bold", fontSize=7.8, leading=10.5, textColor=NAVY))
    return styles

def make_table(data, col_widths):
    t = Table(data, colWidths=col_widths, repeatRows=1)
    t.setStyle(TableStyle([
        ("BACKGROUND", (0, 0), (-1, 0), NAVY),
        ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
        ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
        ("FONTSIZE", (0, 0), (-1, 0), 8),
        ("GRID", (0, 0), (-1, -1), 0.4, BORDER),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, LIGHT_BG]),
        ("LEFTPADDING", (0, 0), (-1, -1), 4),
        ("RIGHTPADDING", (0, 0), (-1, -1), 4),
        ("TOPPADDING", (0, 0), (-1, -1), 4),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
    ]))
    return t

def p(text, style):
    return Paragraph(text, style)

def build_pdf():
    s = build_styles()
    doc = SimpleDocTemplate(
        OUTPUT_PATH, pagesize=A4,
        leftMargin=16 * mm, rightMargin=16 * mm,
        topMargin=16 * mm, bottomMargin=20 * mm,
        title="Stocktracker Security Audit Report After Fixes"
    )
    story = []

    # Cover
    story.append(Spacer(1, 30 * mm))
    story.append(p("STOCKTRACKER", ParagraphStyle("Tag", fontName="Helvetica-Bold", fontSize=11, textColor=INDIGO, spaceAfter=6)))
    story.append(p("Security Audit Remediation<br/>& Verification Report", s["CoverTitle"]))
    story.append(p("Post-Remediation Status of Findings FIND-01 through FIND-22", s["CoverSub"]))

    meta = [
        [p("Report Date", s["CellBold"]), p("December 23, 2026", s["Cell"])],
        [p("Baseline Report", s["CellBold"]), p("Stocktracker_Security_Audit_Report.pdf", s["Cell"])],
        [p("Build & Syntax", s["CellBold"]), p("vite build: PASS | node -c api/index.js & emailService.js: PASS", s["Cell"])],
        [p("Automated Security Tests", s["CellBold"]), p("tests/security_remediation_test.js: 13 PASSED, 0 FAILED", s["Cell"])],
        [p("Dependency Audit", s["CellBold"]), p("Reduced from 22 vulnerabilities (4 Crit, 8 High, 10 Mod) to 15 (2 Crit, 11 High, 2 Mod)", s["Cell"])],
        [p("Updated Risk Rating", s["CellBold"]), p("<b>MODERATE / CONDITIONAL</b> (Pending credential rotation, MongoDB Atlas E2E verification, and Mongoose major upgrade)", s["Cell"])],
    ]
    story.append(make_table(meta, [46 * mm, 132 * mm]))
    story.append(PageBreak())

    # 1. Executive Summary
    story.append(p("1. Remediation Summary & Updated Metrics", s["SecHead"]))
    story.append(p(
        "All targeted code-level security remediations for FIND-01 through FIND-19 and FIND-22 have been implemented across "
        "the Express backend, Mongoose configuration, React/Vite frontend, and deployment/Git configuration. "
        "Unauthenticated HTTP security controls (Helmet CSP/XFO/nosniff, restricted CORS, rate-limiting headers, "
        "sanitized /api/status, dist-only static serving, and Git secret untracking) were verified directly via automated tests. "
        "Authenticated MongoDB-backed flows were validated by syntax/build checks and code review, and remain marked "
        "<b>NOT VERIFIED (Live DB)</b> until MONGODB_URI is configured in the target environment.",
        s["Body"]
    ))

    # 2. Remediation Matrix
    story.append(p("2. Finding-by-Finding Remediation Matrix", s["SecHead"]))
    rows = [
        [p("ID", s["CellBold"]), p("Orig Sev", s["CellBold"]), p("Fix Implemented", s["CellBold"]), p("Files Modified", s["CellBold"]), p("Tests & Result", s["CellBold"])],
        [p("FIND-01", s["CellBold"]), p("Critical", s["Cell"]), p("Untracked .env.local from Git; updated .gitignore (.env*); scrubbed .env.example.", s["Cell"]), p(".gitignore, .env.example", s["Cell"]), p("git ls-files check: <b>PASS</b> (Manual: rotate Atlas/SMTP/JWT secrets)", s["Cell"])],
        [p("FIND-02", s["CellBold"]), p("Critical", s["Cell"]), p("Removed hardcoded JWT_SECRET fallback; fail fast in prod / throw if unset.", s["Cell"]), p("api/index.js", s["Cell"]), p("node -c + startup check: <b>PASS</b>", s["Cell"])],
        [p("FIND-03", s["CellBold"]), p("Critical", s["Cell"]), p("Ran npm audit fix (22 -> 15 vulns; fixed vite, nodemailer, body-parser, ws, cross-spawn).", s["Cell"]), p("package.json, package-lock.json", s["Cell"]), p("npm audit: <b>PARTIAL</b> (mongoose@9 / expo require breaking upgrade)", s["Cell"])],
        [p("FIND-04", s["CellBold"]), p("High", s["Cell"]), p("Added express-rate-limit on /api/auth/login, /register, /forgot-password/*.", s["Cell"]), p("api/index.js", s["Cell"]), p("HTTP RateLimit-Limit header check: <b>PASS</b>", s["Cell"])],
        [p("FIND-05", s["CellBold"]), p("High", s["Cell"]), p("Migrated auth to HttpOnly/SameSite=Strict cookies + X-Requested-With CSRF guard; removed localStorage JWT.", s["Cell"]), p("api/index.js, api.js, authService.js, useAuth.jsx", s["Cell"]), p("vite build: <b>PASS</b>; Live cookie login: <b>NOT VERIFIED</b> (no DB)", s["Cell"])],
        [p("FIND-06", s["CellBold"]), p("High", s["Cell"]), p("Removed plaintext OTP console.log; throw safe error in production when SMTP fails/missing.", s["Cell"]), p("api/emailService.js", s["Cell"]), p("node -c + code review: <b>PASS</b>", s["Cell"])],
        [p("FIND-07", s["CellBold"]), p("High", s["Cell"]), p("Added Helmet (CSP, XFO, nosniff), restricted CORS origins, added vercel.json security headers.", s["Cell"]), p("api/index.js, vercel.json", s["Cell"]), p("HTTP header & CORS probe: <b>PASS</b>", s["Cell"])],
        [p("FIND-08", s["CellBold"]), p("High", s["Cell"]), p("Escaped regex metacharacters in GET /api/stocks colour filter.", s["Cell"]), p("api/index.js", s["Cell"]), p("Code review: <b>PASS</b>; Live query: <b>NOT VERIFIED</b>", s["Cell"])],
        [p("FIND-09", s["CellBold"]), p("Medium", s["Cell"]), p("Fixed setup-email query to userId: { $ne: req.user.userId }.", s["Cell"]), p("api/index.js", s["Cell"]), p("Code review: <b>PASS</b>; Live route: <b>NOT VERIFIED</b>", s["Cell"])],
        [p("FIND-10", s["CellBold"]), p("Medium", s["Cell"]), p("Enforced 8+ char passwords across all roles; removed plaintext password fallback.", s["Cell"]), p("api/index.js, Profile.jsx", s["Cell"]), p("vite build + review: <b>PASS</b>; Live route: <b>NOT VERIFIED</b>", s["Cell"])],
        [p("FIND-11", s["CellBold"]), p("Medium", s["Cell"]), p("Removed dbName/dbError from /api/status and apiSuccess/apiError responses.", s["Cell"]), p("api/index.js", s["Cell"]), p("HTTP /api/status probe: <b>PASS</b>", s["Cell"])],
        [p("FIND-12", s["CellBold"]), p("Medium", s["Cell"]), p("Removed project-root static fallback; serve only dist/ and return 404 if missing.", s["Cell"]), p("api/index.js", s["Cell"]), p("HTTP /package.json probe: <b>PASS</b>", s["Cell"])],
        [p("FIND-13", s["CellBold"]), p("Medium", s["Cell"]), p("Untracked data_fallback.json from Git; MongoDB-only 503 verified.", s["Cell"]), p("api/index.js, .gitignore", s["Cell"]), p("git ls-files & 503 probe: <b>PASS</b> (Manual: run migrate script)", s["Cell"])],
        [p("FIND-14", s["CellBold"]), p("Medium", s["Cell"]), p("Set tls: { rejectUnauthorized: true } unconditionally for custom SMTP.", s["Cell"]), p("api/emailService.js", s["Cell"]), p("node -c + review: <b>PASS</b>", s["Cell"])],
        [p("FIND-15", s["CellBold"]), p("Medium", s["Cell"]), p("Added E11000 rollback on Activity.create for multi-instance serverless idempotency.", s["Cell"]), p("api/index.js", s["Cell"]), p("Consolidation unit test: <b>PASS</b>; Live race: <b>NOT VERIFIED</b>", s["Cell"])],
        [p("FIND-16", s["CellBold"]), p("Low", s["Cell"]), p("Escaped leading =, +, -, @, tab, CR in exportCSV.js.", s["Cell"]), p("src/utils/exportCSV.js", s["Cell"]), p("vite build + review: <b>PASS</b>", s["Cell"])],
        [p("FIND-17", s["CellBold"]), p("Low", s["Cell"]), p("Removed verbose PII console.log statements in backend and frontend.", s["Cell"]), p("api/index.js, Profile.jsx, ForgotPassword.jsx", s["Cell"]), p("vite build + review: <b>PASS</b>", s["Cell"])],
        [p("FIND-18", s["CellBold"]), p("Low", s["Cell"]), p("Enabled mongoose.set('sanitizeFilter', true) and global $-operator/proto body/query sanitizer.", s["Cell"]), p("api/index.js", s["Cell"]), p("node -c + review: <b>PASS</b>", s["Cell"])],
        [p("FIND-19", s["CellBold"]), p("Low", s["Cell"]), p("Added GET /api/auth/export-data and DELETE /api/auth/account + Profile UI.", s["Cell"]), p("api/index.js, authService.js, Profile.jsx", s["Cell"]), p("vite build: <b>PASS</b>; Live route: <b>NOT VERIFIED</b>", s["Cell"])],
        [p("FIND-22", s["CellBold"]), p("Info", s["Cell"]), p("Aligned AddProduct.jsx UI permission check to canManageStock (Owner & Partner).", s["Cell"]), p("src/pages/AddProduct.jsx", s["Cell"]), p("vite build: <b>PASS</b>", s["Cell"])],
    ]
    story.append(make_table(rows, [18 * mm, 16 * mm, 64 * mm, 38 * mm, 42 * mm]))
    story.append(Spacer(1, 6 * mm))

    # 3. Remaining Issues & Manual Actions
    story.append(p("3. Remaining Issues, New Findings & Required Manual Actions", s["SecHead"]))
    story.append(p(
        "• <b>New Findings:</b> None introduced by the remediation changes.<br/>"
        "• <b>Remaining Dependency Advisories (FIND-03):</b> 15 vulnerabilities remain in `mongoose@8.x` (2 Critical via `mongodb` driver) "
        "and `expo` (11 High, 2 Moderate via `plist`/`minimatch`). Upgrading `mongoose` to `9.x` or removing unused `expo` from web dependencies is recommended after staging tests.<br/>"
        "• <b>Manual Actions Required:</b><br/>"
        "  1. Rotate exposed MongoDB Atlas password, Gmail App Password, and `JWT_SECRET` in MongoDB Atlas, Google Account, and Vercel.<br/>"
        "  2. Set `MONGODB_URI`, `JWT_SECRET`, `ALLOWED_ORIGINS`, and SMTP variables in `.env` / Vercel Environment Variables.<br/>"
        "  3. Run `node scripts/migrate_json_to_mongodb.js --delete` to migrate `data_fallback.json` into MongoDB and remove the local JSON file.<br/>"
        "  4. Execute full authenticated E2E verification (login, registration, OTP reset, RBAC, duplicate stock idempotency, account deletion) against MongoDB Atlas in staging.",
        s["Body"]
    ))

    doc.build(story, onFirstPage=add_page_number, onLaterPages=add_page_number)
    print("Generated PDF:", OUTPUT_PATH, "Size:", os.path.getsize(OUTPUT_PATH), "bytes")

if __name__ == "__main__":
    build_pdf()
