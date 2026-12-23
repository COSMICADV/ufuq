'use client';

import type { Locale, Translator } from '@ufuq/i18n';
import { useCallback, useEffect, useState } from 'react';

import { ApiError, issueKeys } from '../../lib/api-client';
import { isMoney } from '../../lib/restaurant';
import { loadStyle, saveStyleGrid, saveStyleVariant, splitLabels } from '../../lib/supermarket';
import type { CatalogueProduct, Style, StyleVariant, SupermarketMe } from '../../lib/supermarket';
import { Badge, Button, Field, Input, Modal, Toggle } from '../design-system';

import { moneyText, productName, quantityText } from './supermarket-parts';

/** The grid's own problems, in words. */
function gridProblem(t: Translator, error: unknown): string {
  if (error instanceof ApiError) {
    const fields = issueKeys(error);
    const issue = fields.product?.[0] ?? fields.sizes?.[0] ?? fields.colours?.[0];
    if (issue && ['has_stock', 'has_barcodes', 'weighed', 'is_variant'].includes(issue))
      return t(`supermarket.styles.problem.${issue}`);
    if (issue === 'duplicate') return t('supermarket.styles.problem.duplicate');
    if (issue === 'too_long') return t('supermarket.styles.problem.too_long');
    if (issue === 'too_many') return t('supermarket.styles.problem.too_many');
    if (issue === 'required') return t('supermarket.styles.problem.required');
  }
  return t('supermarket.styles.problem.failed');
}

/**
 * The owner gives a product sizes and colours. Each pair becomes its own
 * product with a barcode, price and stock; the grid shows them all.
 */
export function StyleDialog({
  t,
  me,
  locale,
  product,
  onClose,
}: {
  readonly t: Translator;
  readonly me: SupermarketMe;
  readonly locale: Locale;
  readonly product: CatalogueProduct;
  readonly onClose: () => void;
}): React.JSX.Element {
  const [style, setStyle] = useState<Style | null>(null);
  const [failed, setFailed] = useState(false);
  const [sizes, setSizes] = useState('');
  const [colours, setColours] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => {
    setFailed(false);
    loadStyle(locale, product.id).then(
      (value) => {
        setStyle(value);
        setSizes(value.sizes.join(', '));
        setColours(value.colours.join(', '));
      },
      () => setFailed(true),
    );
  }, [locale, product.id]);
  useEffect(load, [load]);

  const save = async (): Promise<void> => {
    setBusy(true);
    setProblem(null);
    try {
      const saved = await saveStyleGrid(locale, product.id, {
        sizes: splitLabels(sizes),
        colours: splitLabels(colours),
      });
      setStyle(saved);
      setSizes(saved.sizes.join(', '));
      setColours(saved.colours.join(', '));
    } catch (error) {
      setProblem(gridProblem(t, error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      title={t('supermarket.styles.title', { name: productName(product, locale) })}
      closeLabel={t('action.close')}
      onClose={onClose}
    >
      {failed ? (
        <div role="alert">
          <p>{t('supermarket.styles.problem.failed')}</p>
          <Button variant="secondary" size="sm" onClick={load}>
            {t('action.retry')}
          </Button>
        </div>
      ) : !style ? (
        <p aria-busy="true">{t('supermarket.styles.loading')}</p>
      ) : (
        <div className="store-style">
          <p className="store-muted">
            {style.is_style ? t('supermarket.styles.help') : t('supermarket.styles.help_new')}
          </p>
          <div className="store-style__axes">
            <Field
              label={t('supermarket.styles.sizes')}
              helper={t('supermarket.styles.sizes_hint')}
            >
              <Input value={sizes} maxLength={600} onChange={(e) => setSizes(e.target.value)} />
            </Field>
            <Field
              label={t('supermarket.styles.colours')}
              helper={t('supermarket.styles.colours_hint')}
            >
              <Input value={colours} maxLength={600} onChange={(e) => setColours(e.target.value)} />
            </Field>
          </div>
          {problem ? (
            <p className="store-failure" role="alert">
              {problem}
            </p>
          ) : null}
          <Button loading={busy} onClick={() => void save()}>
            {style.is_style ? t('supermarket.styles.save') : t('supermarket.styles.make')}
          </Button>
          {style.variants.length ? (
            <table className="store-style__grid">
              <thead>
                <tr>
                  <th scope="col">{t('supermarket.styles.size')}</th>
                  <th scope="col">{t('supermarket.styles.colour')}</th>
                  <th scope="col">{t('supermarket.styles.barcode')}</th>
                  <th scope="col">{t('supermarket.styles.price')}</th>
                  <th scope="col">{t('supermarket.styles.stock')}</th>
                  <th scope="col">{t('supermarket.styles.on_sale')}</th>
                </tr>
              </thead>
              <tbody>
                {style.variants.map((v) => (
                  <VariantRow
                    key={v.id}
                    t={t}
                    me={me}
                    locale={locale}
                    styleId={style.id}
                    variant={v}
                    onSaved={setStyle}
                  />
                ))}
              </tbody>
            </table>
          ) : null}
        </div>
      )}
    </Modal>
  );
}

function VariantRow({
  t,
  me,
  locale,
  styleId,
  variant,
  onSaved,
}: {
  readonly t: Translator;
  readonly me: SupermarketMe;
  readonly locale: Locale;
  readonly styleId: string;
  readonly variant: StyleVariant;
  readonly onSaved: (style: Style) => void;
}): React.JSX.Element {
  const [price, setPrice] = useState(variant.price);
  const [barcode, setBarcode] = useState(variant.barcode ?? '');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setPrice(variant.price);
    setBarcode(variant.barcode ?? '');
  }, [variant.price, variant.barcode]);
  const changed = price !== variant.price || barcode.trim() !== (variant.barcode ?? '');
  const send = async (body: Parameters<typeof saveStyleVariant>[3]): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      onSaved(await saveStyleVariant(locale, styleId, variant.id, body));
    } catch (failure) {
      const fields = failure instanceof ApiError ? issueKeys(failure) : {};
      setError(
        fields.barcode?.includes('already_taken')
          ? t('supermarket.styles.problem.barcode_taken')
          : t('supermarket.styles.problem.failed'),
      );
    } finally {
      setBusy(false);
    }
  };
  const saveRow = (): void => {
    if (!isMoney(price)) {
      setError(t('supermarket.styles.problem.price'));
      return;
    }
    void send({
      ...(price !== variant.price ? { selling_price: price.trim() } : {}),
      ...(barcode.trim() !== (variant.barcode ?? '') ? { barcode: barcode.trim() || null } : {}),
    });
  };
  return (
    <tr className={variant.active ? '' : 'is-off'}>
      <th scope="row">{variant.size ?? '—'}</th>
      <td>{variant.colour ?? '—'}</td>
      <td>
        <Input
          value={barcode}
          dir="ltr"
          size={14}
          aria-label={t('supermarket.styles.barcode')}
          onChange={(e) => setBarcode(e.target.value)}
        />
        <small dir="ltr" className="store-muted">
          {variant.sku}
        </small>
      </td>
      <td>
        <Input
          value={price}
          inputMode="decimal"
          dir="ltr"
          size={8}
          aria-label={t('supermarket.styles.price')}
          onChange={(e) => setPrice(e.target.value)}
        />
        {changed ? (
          <Button size="sm" loading={busy} onClick={saveRow}>
            {t('supermarket.styles.save_row')}
          </Button>
        ) : (
          <small className="store-muted">{moneyText(variant.price, me, locale)}</small>
        )}
        {error ? (
          <small className="store-failure" role="alert">
            {error}
          </small>
        ) : null}
      </td>
      <td className="store-num">
        {Number(variant.stock) > 0 ? (
          quantityText(variant.stock, locale)
        ) : (
          <Badge tone="warning">{t('supermarket.styles.none_left')}</Badge>
        )}
      </td>
      <td>
        <Toggle
          label={t('supermarket.styles.on_sale')}
          checked={variant.active}
          disabled={busy}
          onChange={(e) => void send({ active: e.target.checked })}
        />
      </td>
    </tr>
  );
}
