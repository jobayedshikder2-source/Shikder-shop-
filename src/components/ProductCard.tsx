import React, {useEffect, useRef, useState} from 'react';
import {Link} from 'react-router-dom';
import {Check, Heart, ShoppingBag, Star} from 'lucide-react';
import {motion} from 'motion/react';
import {useStore} from '../context/StoreContext';
import {formatBDT} from '../lib/bd-locations';
import type {Product} from '../types/ecommerce';
import {ImageWithFallback} from './ImageWithFallback';

export const ProductCard: React.FC<{product: Product}> = ({product}) => {
  const {addToCart, toggleWishlist, wishlist, language, t, categories} = useStore();
  const [justAdded, setJustAdded] = useState(false);
  const timerRef = useRef<number | null>(null);
  const isSaved = wishlist.includes(product.id);
  const effectivePrice =
    product.discountedPrice && product.discountedPrice > 0 && product.discountedPrice < product.regularPrice
      ? product.discountedPrice
      : product.regularPrice;
  const discountPct =
    effectivePrice < product.regularPrice
      ? Math.round(((product.regularPrice - effectivePrice) / product.regularPrice) * 100)
      : 0;
  const categoryName = categories.find((c) => c.id === product.categoryId)?.name || 'Catalog';
  const displayName = language === 'bn' && product.nameBn ? product.nameBn : product.name;

  useEffect(() => {
    return () => {
      if (timerRef.current) window.clearTimeout(timerRef.current);
    };
  }, []);

  const handleAdd = () => {
    addToCart(product);
    setJustAdded(true);
    if (timerRef.current) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => setJustAdded(false), 1200);
  };

  return (
    <motion.article
      initial={{opacity: 0, y: 12}}
      whileInView={{opacity: 1, y: 0}}
      viewport={{once: true, amount: 0.12}}
      whileHover={{y: -3}}
      transition={{duration: 0.22, ease: [0.22, 1, 0.36, 1]}}
      className="group h-full rounded-xl bg-light-surface-container-lowest dark:bg-dark-surface-container-low border border-light-outline-variant dark:border-dark-outline-variant p-3.5 flex flex-col justify-between gap-3 transition-shadow duration-200 hover:shadow-md"
    >
      <div className="flex flex-col gap-3">
        <div className="relative rounded-lg overflow-hidden bg-light-surface-container-low dark:bg-dark-surface-container aspect-[4/3]">
          <Link to={`/products/${product.slug}`} className="block w-full h-full">
            <ImageWithFallback
              src={product.images?.[0]}
              alt={product.name}
              className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.04]"
            />
          </Link>
          {discountPct > 0 && (
            <span className="absolute top-2 left-2 px-2 py-0.5 rounded-full bg-light-secondary dark:bg-dark-secondary text-light-on-secondary dark:text-dark-on-secondary text-[11px] font-semibold tabular-nums">
              -{discountPct}%
            </span>
          )}
          <motion.button
            type="button"
            whileTap={{scale: 0.85}}
            animate={{scale: isSaved ? [1, 1.15, 1] : 1}}
            transition={{duration: 0.22}}
            onClick={() => toggleWishlist(product.id)}
            aria-label={isSaved ? 'Remove from wishlist' : 'Add to wishlist'}
            className={`absolute top-2 right-2 w-8 h-8 rounded-full flex items-center justify-center border transition-colors ${
              isSaved
                ? 'bg-light-secondary text-light-on-secondary border-light-secondary'
                : 'bg-light-surface-bright/90 dark:bg-dark-surface-container/90 text-light-on-surface dark:text-dark-on-surface border-light-outline-variant dark:border-dark-outline-variant'
            }`}
          >
            <Heart className={`w-4 h-4 ${isSaved ? 'fill-current' : ''}`} />
          </motion.button>
        </div>

        <div className="flex flex-col gap-1">
          <div className="flex items-center gap-1.5 text-xs text-light-on-surface-variant dark:text-dark-on-surface-variant">
            <span className="truncate">{categoryName}</span>
            <span aria-hidden="true">·</span>
            <span className="inline-flex items-center gap-1 tabular-nums shrink-0">
              <Star className="w-3.5 h-3.5 fill-amber-500 text-amber-500" />
              <span className="font-medium text-light-on-surface dark:text-dark-on-surface">
                {(product.ratingAvg ?? 0) > 0 ? product.ratingAvg.toFixed(1) : 'New'}
              </span>
              {(product.ratingCount ?? 0) > 0 && (
                <span className="text-light-outline dark:text-dark-outline">({product.ratingCount})</span>
              )}
            </span>
          </div>

          <Link to={`/products/${product.slug}`} className="hover:underline">
            <h3 className="font-title text-[15px] font-semibold text-light-on-surface dark:text-dark-on-surface line-clamp-1">
              {displayName}
            </h3>
          </Link>

          <div className="flex items-baseline gap-2 pt-0.5">
            <span className="font-title text-lg font-semibold text-light-primary dark:text-dark-primary tabular-nums">
              {formatBDT(effectivePrice)}
            </span>
            {discountPct > 0 && (
              <span className="text-xs text-light-outline dark:text-dark-outline line-through tabular-nums">
                {formatBDT(product.regularPrice)}
              </span>
            )}
          </div>
        </div>
      </div>

      <motion.button
        type="button"
        whileTap={{scale: product.stockQuantity > 0 ? 0.96 : 1}}
        disabled={product.stockQuantity <= 0}
        onClick={handleAdd}
        className={`w-full inline-flex items-center justify-center gap-2 px-4 py-2 rounded-full text-sm font-semibold whitespace-nowrap transition-colors ${
          product.stockQuantity > 0
            ? justAdded
              ? 'bg-success text-white'
              : 'bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary hover:opacity-95'
            : 'bg-light-surface-container-high dark:bg-dark-surface-container-high text-light-outline dark:text-dark-outline cursor-not-allowed'
        }`}
      >
        {justAdded ? <Check className="w-4 h-4 shrink-0" /> : <ShoppingBag className="w-4 h-4 shrink-0" />}
        <span>{product.stockQuantity > 0 ? (justAdded ? 'Added' : t('addToCart')) : t('outOfStock')}</span>
      </motion.button>
    </motion.article>
  );
};
