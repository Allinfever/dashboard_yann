import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowUp, ArrowDown, StickyNote, Copy, Check } from 'lucide-react';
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
const EMPTY = { niveaux: {}, ordre: [], notes: {} };

const ticketId = (row) => (row['Identifiant'] || '').replace(/^0+/, '');
const formatDay = (value) => {
    const m = (value || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
    return m ? `${m[3]}/${m[2]}` : '';
};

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
    const [copied, setCopied] = useState(false);
    const saveTimer = useRef(null);
    const saving = useRef(Promise.resolve());

    useEffect(() => {
        let cancelled = false;
        fetch(`/api/mantis/prioritization?source=${source}`)
            .then(r => (r.ok ? r.json() : Promise.reject(new Error(r.status))))
            .then(data => {
                if (cancelled) return;
                setState({ niveaux: data.niveaux || {}, ordre: data.ordre || [], notes: data.notes || {} });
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

    const copyRanking = () => {
        const lines = [`Priorisation SD – ${title}`];
        tiers.forEach(t => {
            if (!t.all.length) return;
            lines.push('', `${t.label} (${t.all.length})`);
            t.all.forEach((r, i) => {
                const id = ticketId(r);
                const p = r['priorite_p'] ? ` · ${r['priorite_p']}` : '';
                lines.push(`${t.level === '0' ? '-' : `${i + 1}.`} #${id} [${r['État']}${p}] ${r['Résumé']} — ${r['Affecté à']}`);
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
                                    const p = row['priorite_p'];
                                    return (
                                        <li key={id} className={styles.card} style={{ '--tier': tier.color }}>
                                            <span className={styles.rank}>{tier.level === '0' ? '·' : idx + 1}</span>
                                            <div className={styles.main}>
                                                <div className={styles.title}>
                                                    <a href={`${baseUrl}/view.php?id=${id}`} target="_blank" rel="noopener noreferrer">#{id}</a>
                                                    {row['Résumé']}
                                                </div>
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
