import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowUp, ArrowDown, StickyNote, Copy, Check, FileText, FileSpreadsheet, Printer } from 'lucide-react';
import { PRIORITY_COLORS, priorityColor } from '../../config/colors';
import styles from './SdPrioritization.module.css';

// Personal ranking of the open SD tickets: three levels, an order inside each, a note per ticket.
// Saved on the server (one file per Mantis source), so it follows from one computer to another.

const TIERS = [
    { level: '1', label: 'Priorité 1', hint: 'À traiter en premier.', color: PRIORITY_COLORS.P1 },
    { level: '2', label: 'Priorité 2', hint: 'Ensuite.', color: PRIORITY_COLORS.P2 },
    { level: '3', label: 'Priorité 3', hint: 'Plus tard.', color: PRIORITY_COLORS.P3 },
    { level: '0', label: 'À classer', hint: 'Triées par priorité Mantis, puis date de soumission.', color: PRIORITY_COLORS['Non renseignée'] }
];
const EMPTY = { niveaux: {}, ordre: [], notes: {}, resumes: {} };

const ticketId = (row) => (row['Identifiant'] || '').replace(/^0+/, '');
const formatDay = (value) => {
    const m = (value || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
    return m ? `${m[3]}/${m[2]}` : '';
};
const formatDate = (value) => {
    const m = (value || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
    return m ? `${m[3]}/${m[2]}/${m[1]}` : '';
};
const escapeHtml = (text) => String(text ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Unclassified tickets: Mantis P first, "urgente" next, then the oldest
const defaultCompare = (a, b) => {
    const pa = a['priorite_p'] || 'P9';
    const pb = b['priorite_p'] || 'P9';
    if (pa !== pb) return pa < pb ? -1 : 1;
    const ua = a['Priorité'] === 'urgente';
    const ub = b['Priorité'] === 'urgente';
    if (ua !== ub) return ua ? -1 : 1;
    return (a['Date de soumission'] || '').localeCompare(b['Date de soumission'] || '');
};

const SdPrioritization = ({ rows, visibleRows, baseUrl, source, title }) => {
    const [state, setState] = useState(EMPTY);
    const [loaded, setLoaded] = useState(false);
    const [status, setStatus] = useState({ text: 'Chargement du classement…', ok: false });
    const [openNotes, setOpenNotes] = useState({});
    const [openResumes, setOpenResumes] = useState({});
    const [exporting, setExporting] = useState(false);
    const [copied, setCopied] = useState(false);
    const saveTimer = useRef(null);
    const saving = useRef(Promise.resolve());

    useEffect(() => {
        let cancelled = false;
        fetch(`/api/mantis/prioritization?source=${source}`)
            .then(r => (r.ok ? r.json() : Promise.reject(new Error(r.status))))
            .then(data => {
                if (cancelled) return;
                setState({ niveaux: data.niveaux || {}, ordre: data.ordre || [], notes: data.notes || {}, resumes: data.resumes || {} });
                setStatus({ text: data.updatedAt ? `Classement enregistré le ${new Date(data.updatedAt).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })}` : 'Aucun classement encore', ok: true });
            })
            .catch(() => !cancelled && setStatus({ text: 'Lecture du classement impossible : les modifications ne seront pas enregistrées', ok: false }))
            .finally(() => !cancelled && setLoaded(true));
        return () => { cancelled = true; clearTimeout(saveTimer.current); };
    }, [source]);

    // One write at a time, after a short pause in the edits
    const save = (next) => {
        setStatus({ text: 'Modification en attente…', ok: false });
        clearTimeout(saveTimer.current);
        saveTimer.current = setTimeout(() => {
            saving.current = saving.current.then(() => fetch(`/api/mantis/prioritization?source=${source}`, {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(next)
            }).then(r => {
                if (!r.ok) throw new Error(r.status);
                setStatus({ text: `Enregistré à ${new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}`, ok: true });
            }).catch(() => setStatus({ text: 'Échec de l’enregistrement : réessaie dans un instant', ok: false })));
        }, 600);
    };

    const update = (fn) => {
        const next = fn(state);
        if (next === state) return;
        setState(next);
        save(next);
    };

    const levelOf = (id) => state.niveaux[id] || '0';

    const tiers = useMemo(() => {
        const pos = new Map(state.ordre.map((id, i) => [id, i]));
        return TIERS.map(tier => {
            const all = rows.filter(r => (state.niveaux[ticketId(r)] || '0') === tier.level);
            if (tier.level === '0') all.sort(defaultCompare);
            else all.sort((a, b) => {
                const x = pos.get(ticketId(a));
                const y = pos.get(ticketId(b));
                if (x === undefined && y === undefined) return defaultCompare(a, b);
                if (x === undefined) return 1;
                if (y === undefined) return -1;
                return x - y;
            });
            return { ...tier, all };
        });
    }, [rows, state]);

    // Order of the classified tickets as shown, used as the base for every change
    const currentOrder = () => tiers.filter(t => t.level !== '0').flatMap(t => t.all.map(ticketId));

    const setLevel = (id, level) => update(prev => {
        if ((prev.niveaux[id] || '0') === level) return prev;
        const niveaux = { ...prev.niveaux };
        let ordre = currentOrder().filter(x => x !== id);
        if (level === '0') delete niveaux[id];
        else {
            niveaux[id] = level;
            ordre = [...ordre, id];
        }
        return { ...prev, niveaux, ordre };
    });

    const move = (id, delta) => update(prev => {
        const tier = tiers.find(t => t.level === (prev.niveaux[id] || '0'));
        const ids = tier.all.map(ticketId);
        const i = ids.indexOf(id);
        const j = i + delta;
        if (j < 0 || j >= ids.length) return prev;
        const ordre = currentOrder();
        const a = ordre.indexOf(ids[i]);
        const b = ordre.indexOf(ids[j]);
        [ordre[a], ordre[b]] = [ordre[b], ordre[a]];
        return { ...prev, ordre };
    });

    const setNote = (id, text) => update(prev => {
        const notes = { ...prev.notes };
        if (text.trim()) notes[id] = text; else delete notes[id];
        return { ...prev, notes };
    });

    const setResume = (id, text) => update(prev => {
        const resumes = { ...prev.resumes };
        if (text.trim()) resumes[id] = text; else delete resumes[id];
        return { ...prev, resumes };
    });

    // The ranking as exported: the tickets shown (filters applied), in the order shown
    const exportTiers = () => tiers.map(t => ({
        level: t.level,
        label: t.label,
        rows: t.all.filter(r => visibleIds.has(ticketId(r))).map(r => {
            const id = ticketId(r);
            return {
                id,
                sujet: r['Résumé'] || '',
                resume: state.resumes[id] || '',
                etat: r['État'] || '',
                p: r['priorite_p'] || '',
                urgente: r['Priorité'] === 'urgente',
                categorie: r['Catégorie'] || '',
                affecte: r['Affecté à'] || '',
                soumis: formatDate(r['Date de soumission']),
                note: state.notes[id] || ''
            };
        })
    }));

    const exportXlsx = async () => {
        setExporting(true);
        try {
            const r = await fetch('/api/mantis/prioritization/export/xlsx', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ title: `Priorisation SD – ${title}`, tiers: exportTiers(), baseUrl })
            });
            if (!r.ok) throw new Error(r.status);
            const url = URL.createObjectURL(await r.blob());
            const link = document.createElement('a');
            link.href = url;
            link.download = `priorisation_sd_${new Date().toISOString().slice(0, 10)}.xlsx`;
            link.click();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
        } catch {
            setStatus({ text: 'Export Excel impossible', ok: false });
        } finally {
            setExporting(false);
        }
    };

    // Print-ready report: the browser's « Enregistrer au format PDF » gives the PDF
    const exportPdf = () => {
        const data = exportTiers();
        const total = data.reduce((n, t) => n + t.rows.length, 0);
        const today = new Date().toLocaleDateString('fr-FR', { day: '2-digit', month: 'long', year: 'numeric' });
        const kpis = data.map(t => `<div class="kpi" style="--c:${TIERS.find(x => x.level === t.level).color}"><b>${t.rows.length}</b><span>${escapeHtml(t.label)}</span></div>`).join('');
        const sections = data.filter(t => t.rows.length).map(t => {
            const color = TIERS.find(x => x.level === t.level).color;
            const rowsHtml = t.rows.map((r, i) => `
                <tr>
                    <td class="rank">${t.level === '0' ? '–' : i + 1}</td>
                    <td class="id"><a href="${escapeHtml(`${baseUrl}/view.php?id=${r.id}`)}">#${r.id}</a></td>
                    <td>
                        <div class="subject">${escapeHtml(r.sujet)}</div>
                        ${r.resume ? `<div class="summary">${escapeHtml(r.resume)}</div>` : ''}
                        ${r.note ? `<div class="comment"><b>Commentaire :</b> ${escapeHtml(r.note)}</div>` : ''}
                    </td>
                    <td><span class="pill">${escapeHtml(r.etat)}</span>${r.p ? ` <span class="pill strong">${escapeHtml(r.p)}</span>` : ''}${r.urgente ? ' <span class="pill urgent">urgente</span>' : ''}</td>
                    <td>${escapeHtml(r.categorie)}</td>
                    <td>${escapeHtml(r.affecte)}</td>
                    <td class="date">${escapeHtml(r.soumis)}</td>
                </tr>`).join('');
            return `
                <section>
                    <h2 style="--c:${color}">${escapeHtml(t.label)} <span>${t.rows.length} ticket${t.rows.length > 1 ? 's' : ''}</span></h2>
                    <table>
                        <colgroup><col style="width:4%"><col style="width:6%"><col style="width:46%"><col style="width:14%"><col style="width:10%"><col style="width:12%"><col style="width:8%"></colgroup>
                        <thead><tr><th>Rang</th><th>Ticket</th><th>Sujet et résumé</th><th>Statut</th><th>Catégorie</th><th>Affecté à</th><th>Soumis</th></tr></thead>
                        <tbody>${rowsHtml}</tbody>
                    </table>
                </section>`;
        }).join('');
        const html = `<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8"><title>Priorisation SD – ${escapeHtml(title)} – ${today}</title>
            <style>
                @page { size: A4 landscape; margin: 12mm 12mm 14mm; }
                * { box-sizing: border-box; }
                body { margin: 0; font-family: "Segoe UI", Calibri, Arial, sans-serif; color: #0f172a; font-size: 9.5pt; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
                header { display: flex; justify-content: space-between; align-items: flex-end; padding-bottom: 8px; border-bottom: 3px solid #1e293b; }
                header h1 { margin: 0; font-size: 20pt; letter-spacing: -0.01em; }
                header p { margin: 2px 0 0; color: #64748b; font-size: 10pt; }
                header .date { text-align: right; color: #475569; font-size: 9.5pt; }
                .kpis { display: flex; gap: 10px; margin: 12px 0 16px; }
                .kpi { flex: 1; padding: 8px 12px; border: 1px solid #e2e8f0; border-top: 4px solid var(--c); border-radius: 6px; }
                .kpi b { display: block; font-size: 18pt; color: var(--c); line-height: 1.1; }
                .kpi span { color: #475569; font-size: 9pt; }
                section { margin-bottom: 14px; }
                h2 { margin: 0 0 6px; padding: 5px 10px; font-size: 11.5pt; color: #fff; background: var(--c); border-radius: 4px; break-after: avoid; }
                h2 span { float: right; font-weight: 500; font-size: 9.5pt; opacity: 0.9; }
                table { width: 100%; border-collapse: collapse; table-layout: fixed; }
                thead { display: table-header-group; }
                th { padding: 5px 6px; text-align: left; font-size: 8.5pt; text-transform: uppercase; letter-spacing: 0.03em; color: #475569; background: #f1f5f9; border-bottom: 1px solid #cbd5e1; }
                td { padding: 6px; vertical-align: top; border-bottom: 1px solid #e2e8f0; overflow-wrap: anywhere; }
                tr { break-inside: avoid; }
                tbody tr:nth-child(even) td { background: #f8fafc; }
                .rank { font-weight: 700; text-align: center; color: #334155; }
                .id a { color: #0563c1; font-weight: 700; text-decoration: none; }
                .subject { font-weight: 600; }
                .summary { margin-top: 3px; color: #334155; font-style: italic; }
                .comment { margin-top: 4px; padding: 3px 6px; color: #1e293b; background: #fef9c3; border-radius: 3px; font-size: 8.5pt; }
                .pill { display: inline-block; margin: 0 2px 2px 0; padding: 0 5px; font-size: 8pt; border: 1px solid #cbd5e1; border-radius: 3px; white-space: nowrap; }
                .pill.strong { font-weight: 700; }
                .pill.urgent { color: #fff; background: #e11d48; border-color: #e11d48; }
                .date { white-space: nowrap; color: #475569; }
                footer { margin-top: 10px; color: #94a3b8; font-size: 8pt; text-align: right; }
            </style></head><body>
            <header>
                <div><h1>Priorisation des tickets SD</h1><p>${escapeHtml(title)} · ${total} ticket${total > 1 ? 's' : ''} ouvert${total > 1 ? 's' : ''}</p></div>
                <div class="date">Édité le ${today}</div>
            </header>
            <div class="kpis">${kpis}</div>
            ${sections}
            <footer>Source : Mantis – Domaine (Toray) = SD, hors Fermé et Validé</footer>
            <script>window.onload = () => { window.focus(); window.print(); };</script>
            </body></html>`;
        const win = window.open('', '_blank');
        if (!win) {
            setStatus({ text: 'Fenêtre bloquée par le navigateur : autorise les pop-ups pour exporter en PDF', ok: false });
            return;
        }
        win.document.open();
        win.document.write(html);
        win.document.close();
    };

    const copyRanking = () => {
        const lines = [`Priorisation SD – ${title}`];
        tiers.forEach(t => {
            if (!t.all.length) return;
            lines.push('', `${t.label} (${t.all.length})`);
            t.all.forEach((r, i) => {
                const id = ticketId(r);
                const p = r['priorite_p'] ? ` · ${r['priorite_p']}` : '';
                lines.push(`${t.level === '0' ? '-' : `${i + 1}.`} #${id} [${r['État']}${p}] ${r['Résumé']} — ${r['Affecté à']}`);
                if (state.resumes[id]) lines.push(`   Résumé : ${state.resumes[id].replace(/\n/g, ' ')}`);
                if (state.notes[id]) lines.push(`   Note : ${state.notes[id].replace(/\n/g, ' ')}`);
            });
        });
        navigator.clipboard.writeText(lines.join('\n')).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 1600);
        }, () => setStatus({ text: 'Copie refusée par le navigateur', ok: false }));
    };

    const visibleIds = useMemo(() => new Set(visibleRows.map(ticketId)), [visibleRows]);

    return (
        <div className={styles.wrap}>
            <div className={styles.head}>
                <div className={styles.tally}>
                    {tiers.map(t => (
                        <span key={t.level} className={styles.tallyItem} style={{ '--tier': t.color }}>
                            {t.label} · {t.all.length}
                        </span>
                    ))}
                </div>
                <div className={styles.actions}>
                    <span className={status.ok ? styles.statusOk : styles.status}>{status.text}</span>
                    <button type="button" className={styles.copyBtn} onClick={exportPdf} disabled={!loaded} title="Ouvre le rapport prêt à imprimer ; choisis « Enregistrer au format PDF »">
                        <Printer size={14} aria-hidden="true" /> Export PDF
                    </button>
                    <button type="button" className={styles.copyBtn} onClick={exportXlsx} disabled={!loaded || exporting}>
                        <FileSpreadsheet size={14} aria-hidden="true" /> {exporting ? 'Export…' : 'Export Excel'}
                    </button>
                    <button type="button" className={styles.copyBtn} onClick={copyRanking}>
                        {copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
                        {copied ? 'Copié' : 'Copier le classement'}
                    </button>
                </div>
            </div>

            {tiers.map(tier => {
                const shown = tier.all.filter(r => visibleIds.has(ticketId(r)));
                return (
                    <section key={tier.level} className={styles.tier}>
                        <h3 className={styles.tierTitle}>
                            <span className={styles.dot} style={{ background: tier.color }} />
                            {tier.label}
                            <span className={styles.count}>{shown.length === tier.all.length ? tier.all.length : `${shown.length} / ${tier.all.length}`}</span>
                            <span className={styles.hint}>{tier.hint}</span>
                        </h3>
                        {!shown.length ? (
                            <div className={styles.empty}>
                                {tier.all.length ? 'Aucune fiche ne correspond aux filtres.'
                                    : tier.level === '0' ? 'Toutes les fiches sont classées.'
                                        : `Aucune fiche. Clique sur « ${tier.level} » sur une fiche pour la placer ici.`}
                            </div>
                        ) : (
                            <ol className={styles.list}>
                                {shown.map(row => {
                                    const id = ticketId(row);
                                    const idx = tier.all.indexOf(row);
                                    const note = state.notes[id];
                                    const resume = state.resumes[id];
                                    const p = row['priorite_p'];
                                    return (
                                        <li key={id} className={styles.card} style={{ '--tier': tier.color }}>
                                            <span className={styles.rank}>{tier.level === '0' ? '·' : idx + 1}</span>
                                            <div className={styles.main}>
                                                <div className={styles.title}>
                                                    <a href={`${baseUrl}/view.php?id=${id}`} target="_blank" rel="noopener noreferrer">#{id}</a>
                                                    {row['Résumé']}
                                                </div>
                                                {openResumes[id] ? (
                                                    <textarea
                                                        className={styles.resumeInput}
                                                        autoFocus
                                                        value={resume || ''}
                                                        maxLength={600}
                                                        placeholder="En deux phrases : le problème et ce qui est attendu."
                                                        aria-label={`Résumé de la fiche ${id}`}
                                                        onChange={e => setResume(id, e.target.value)}
                                                    />
                                                ) : resume && <p className={styles.resume}>{resume}</p>}
                                                <div className={styles.meta}>
                                                    <span className={row['État'] === 'Résolu' ? styles.chipResolved : styles.chipState}>{row['État']}</span>
                                                    {p && <span className={styles.chipP} style={{ color: priorityColor(p), borderColor: priorityColor(p) }}>{p}</span>}
                                                    {row['Priorité'] === 'urgente' && <span className={styles.chipUrgent}>urgente</span>}
                                                    <span className={styles.chip}>{row['Catégorie']}</span>
                                                    <span className={styles.chip}>{row['Affecté à']}</span>
                                                    <span className={styles.chip}>soumis {formatDay(row['Date de soumission'])}</span>
                                                </div>
                                            </div>
                                            <div className={styles.ctrl}>
                                                <div className={styles.levels} role="group" aria-label={`Priorité de la fiche ${id}`}>
                                                    {[['1', '1'], ['2', '2'], ['3', '3'], ['0', '–']].map(([lvl, text]) => (
                                                        <button
                                                            key={lvl}
                                                            type="button"
                                                            disabled={!loaded}
                                                            aria-pressed={levelOf(id) === lvl}
                                                            title={lvl === '0' ? 'Remettre à classer' : `Priorité ${lvl}`}
                                                            style={{ '--lvl': TIERS.find(t => t.level === lvl).color }}
                                                            onClick={() => setLevel(id, lvl)}
                                                        >{text}</button>
                                                    ))}
                                                </div>
                                                <div className={styles.moves}>
                                                    {tier.level !== '0' && (
                                                        <>
                                                            <button type="button" className={styles.icon} title="Monter" aria-label={`Monter la fiche ${id}`} disabled={idx === 0} onClick={() => move(id, -1)}><ArrowUp size={14} /></button>
                                                            <button type="button" className={styles.icon} title="Descendre" aria-label={`Descendre la fiche ${id}`} disabled={idx === tier.all.length - 1} onClick={() => move(id, 1)}><ArrowDown size={14} /></button>
                                                        </>
                                                    )}
                                                    <button
                                                        type="button"
                                                        className={resume ? styles.iconActive : styles.icon}
                                                        disabled={!loaded}
                                                        onClick={() => setOpenResumes(o => ({ ...o, [id]: !o[id] }))}
                                                    >
                                                        <FileText size={14} aria-hidden="true" />
                                                        {openResumes[id] ? 'Fermer' : resume ? 'Résumé' : '+ Résumé'}
                                                    </button>
                                                    <button
                                                        type="button"
                                                        className={note ? styles.iconActive : styles.icon}
                                                        disabled={!loaded}
                                                        onClick={() => setOpenNotes(o => ({ ...o, [id]: !o[id] }))}
                                                    >
                                                        <StickyNote size={14} aria-hidden="true" />
                                                        {openNotes[id] ? 'Fermer' : note ? 'Note' : '+ Note'}
                                                    </button>
                                                </div>
                                            </div>
                                            {openNotes[id] ? (
                                                <textarea
                                                    className={styles.noteInput}
                                                    autoFocus
                                                    value={note || ''}
                                                    placeholder="Pourquoi cette priorité, dépendances, prochaine action…"
                                                    aria-label={`Note sur la fiche ${id}`}
                                                    onChange={e => setNote(id, e.target.value)}
                                                />
                                            ) : note && <div className={styles.note}>{note}</div>}
                                        </li>
                                    );
                                })}
                            </ol>
                        )}
                    </section>
                );
            })}
        </div>
    );
};

export default SdPrioritization;
