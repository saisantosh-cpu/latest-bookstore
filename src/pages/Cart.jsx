import React, { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Trash2, Plus, Minus, ArrowRight, AlertCircle, ShoppingBag} from 'lucide-react';
import { useCart } from '../hooks/useCart';
import { useBooks } from '../hooks/useBooks';
import BookCard from '../components/BookCard';

const Cart = () => {
  const { cart, removeFromCart, updateQuantity, getCartTotal, clearCart } = useCart();
  const { books } = useBooks();
  const [couponOffers, setCouponOffers] = useState([]);
  const [couponOffersLoading, setCouponOffersLoading] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const loadCouponOffers = async () => {
      setCouponOffersLoading(true);
      try {
        const response = await fetch('/api/coupon-offers', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        });
        if (!response.ok) throw new Error('Could not load coupon offers');
        const data = await response.json();
        if (!cancelled) setCouponOffers(Array.isArray(data.offers) ? data.offers : []);
      } catch (error) {
        // The cart remains usable if offer suggestions are temporarily unavailable.
        if (!cancelled) setCouponOffers([]);
        console.error('Failed to load coupon offers:', error);
      } finally {
        if (!cancelled) setCouponOffersLoading(false);
      }
    };
    loadCouponOffers();
    return () => { cancelled = true; };
  }, []);
  const navigate = useNavigate();

  // Recommendations: top 3 trending books not in cart
  const recommendations = books
    .filter(b => b.trending && !cart.some(cartItem => cartItem.id === b.id))
    .slice(0, 3);

  if (cart.length === 0) {
    return (
      <div className="py-20 max-w-lg mx-auto text-center font-sans">
        <div className="w-16 h-16 bg-[#F2EAE0] dark:bg-[#1A1A20] rounded-full flex items-center justify-center mx-auto mb-5 text-[#877F74]">
          <ShoppingBag size={28} />
        </div>
        <h2 className="font-serif text-2xl sm:text-3xl font-bold text-[#1C1A18] dark:text-[#F5F3EF] mb-2">
          Your book satchel is empty
        </h2>
        <p className="text-xs sm:text-sm text-[#575047] dark:text-[#CBC4B8] mb-6 leading-relaxed max-w-sm mx-auto">
          No volumes have been added yet. Browse our curated stacks to discover titles worthy of your reading table.
        </p>
        <Link 
          to="/books" 
          className="inline-flex items-center justify-center px-6 py-3 bg-[#1C1A18] hover:bg-[#2E2A27] text-[#FAF6EE] dark:bg-[#FAF6EE] dark:hover:bg-[#FFFFFF] dark:text-[#1C1A18] text-xs font-semibold uppercase tracking-wider rounded transition-colors shadow-sm"
        >
          <span>Explore The Catalog</span>
          <ArrowRight size={14} className="ml-2" />
        </Link>
      </div>
    );
  }

  const subtotal = getCartTotal();
  const tax = Math.round(subtotal * 0.08); // 8% tax calculation
  const total = subtotal + tax;

  // Calculate savings
  const totalOriginalPrice = cart.reduce((acc, item) => acc + ((item.originalPrice || item.price) * item.quantity), 0);
  const savings = totalOriginalPrice > subtotal ? totalOriginalPrice - subtotal : 0;
  const itemCount = cart.reduce((total, item) => total + item.quantity, 0);

  // Coupon threshold upsell: only use active coupons that define a minimum order amount.
  // The coupon must still be validated and applied by checkout.
  const thresholdCoupons = couponOffers
    .filter((coupon) => Number(coupon.minOrderAmount) > 0 && Number(coupon.percent) > 0)
    .sort((a, b) => Number(a.minOrderAmount) - Number(b.minOrderAmount));

  const eligibleThresholdCoupons = thresholdCoupons.filter(
    (coupon) => subtotal >= Number(coupon.minOrderAmount)
  );
  const bestEligibleThresholdCoupon = eligibleThresholdCoupons.reduce(
    (best, coupon) => !best || Number(coupon.percent) > Number(best.percent) ? coupon : best,
    null
  );
  const nextThresholdCoupon = thresholdCoupons.find(
    (coupon) => Number(coupon.minOrderAmount) > subtotal &&
      (!bestEligibleThresholdCoupon || Number(coupon.percent) > Number(bestEligibleThresholdCoupon.percent))
  );
  const amountToNextCoupon = nextThresholdCoupon
    ? Math.max(0, Number(nextThresholdCoupon.minOrderAmount) - subtotal)
    : 0;
  const progressToNextCoupon = nextThresholdCoupon
    ? Math.min(100, (subtotal / Number(nextThresholdCoupon.minOrderAmount)) * 100)
    : 100;

  return (
    <div className="pb-20 font-sans">
      
      {/* Header */}
      <div className="mb-8 pb-4 border-b border-[#DCD0BF]/70 dark:border-[#2A2A33]">
        <h1 className="font-serif text-3xl sm:text-4xl font-bold text-[#1C1A18] dark:text-[#F5F3EF]">
          Shopping Cart
        </h1>
        <p className="text-xs sm:text-sm text-[#877F74] dark:text-[#8E887E] mt-0.5">
          Review your selected volumes before proceeding to checkout ({itemCount} {itemCount === 1 ? 'item' : 'items'})
        </p>
      </div>
      
      <div className="flex flex-col lg:flex-row gap-8 lg:gap-12">
        
        {/* Cart Items List */}
        <div className="w-full lg:w-2/3 space-y-4">
          {cart.map((item) => {
            const itemTotal = item.price * item.quantity;
            const hasItemDiscount = item.originalPrice && item.originalPrice > item.price;
            const itemSavings = hasItemDiscount ? (item.originalPrice - item.price) * item.quantity : 0;

            return (
              <div 
                key={`${item.id}-${item.selectedSize || ''}`} 
                className="flex flex-col sm:flex-row bg-[#FFFFFF] dark:bg-[#1A1A20] rounded border border-[#EDE4D8] dark:border-[#2A2A33] p-4 sm:p-5 gap-4 sm:gap-6 shadow-sm"
              >
                {/* Book Thumbnail */}
                <Link to={`/books/${item.id}`} className="flex-shrink-0 self-start">
                  <div className="w-20 h-28 sm:w-24 sm:h-36 rounded-sm overflow-hidden book-spine shadow-book bg-[#FAF6EE] dark:bg-[#121215]">
                    <img 
                      src={item.image} 
                      alt={item.title} 
                      loading="lazy"
                      decoding="async"
                      className="w-full h-full object-cover"
                    />
                  </div>
                </Link>
                
                {/* Details & Controls */}
                <div className="flex-grow flex flex-col justify-between">
                  <div>
                    <div className="flex justify-between items-start gap-4 mb-1">
                      <Link to={`/books/${item.id}`} className="group">
                        <h3 className="font-serif font-bold text-base sm:text-lg text-[#1C1A18] dark:text-[#F5F3EF] group-hover:text-[#C85A32] dark:group-hover:text-[#E06F45] transition-colors line-clamp-2">
                          {item.title}
                        </h3>
                      </Link>
                      
                      <div className="text-right whitespace-nowrap">
                        <span className="font-serif font-bold text-base sm:text-lg text-[#1C1A18] dark:text-[#F5F3EF] block">
                          ₹{itemTotal.toLocaleString('en-IN')}
                        </span>
                        {hasItemDiscount && (
                          <span className="text-[11px] text-[#2E7D32] dark:text-green-400 block font-medium">
                            Saved ₹{itemSavings.toLocaleString('en-IN')}
                          </span>
                        )}
                      </div>
                    </div>

                    <p className="text-xs text-[#575047] dark:text-[#CBC4B8] mb-2">By {item.author}{item.selectedSize && <span className="ml-2 inline-flex items-center px-1.5 py-0.5 rounded border border-[#DCD0BF] dark:border-[#363644] text-[10px] font-bold text-[#1C1A18] dark:text-[#F5F3EF] align-middle">Size: {item.selectedSize}</span>}</p>
                    
                    {/* Low Stock Indicator */}
                    {item.stockQuantity !== undefined && item.stockQuantity <= 5 && item.stockQuantity > 0 && (
                      <div className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-700 dark:text-amber-400 bg-amber-50 dark:bg-amber-950/40 px-2 py-0.5 rounded">
                        <AlertCircle size={12} /> Only {item.stockQuantity} copies remaining
                      </div>
                    )}
                  </div>
                  
                  {/* Quantity and Remove Toolbar */}
                  <div className="flex justify-between items-center pt-4 mt-2 border-t border-[#EDE4D8]/60 dark:border-[#2A2A33]">
                    <div className="flex items-center gap-2">
                      <span className="text-xs text-[#877F74]">Qty:</span>
                      <div className="inline-flex items-center bg-[#FAF6EE] dark:bg-[#121215] border border-[#DCD0BF] dark:border-[#363644] rounded">
                        <button 
                          onClick={() => updateQuantity(item.id, item.quantity - 1, item.selectedSize)}
                          className="p-1.5 text-[#575047] hover:text-[#1C1A18] disabled:opacity-30"
                          disabled={item.quantity <= 1}
                          aria-label="Decrease quantity"
                        >
                          <Minus size={12} />
                        </button>
                        <span className="w-6 text-center text-xs font-bold font-mono text-[#1C1A18] dark:text-[#F5F3EF]">
                          {item.quantity}
                        </span>
                        <button 
                          onClick={() => updateQuantity(item.id, item.quantity + 1, item.selectedSize)}
                          className="p-1.5 text-[#575047] hover:text-[#1C1A18] disabled:opacity-30"
                          disabled={item.stockQuantity !== undefined && item.quantity >= item.stockQuantity}
                          aria-label="Increase quantity"
                        >
                          <Plus size={12} />
                        </button>
                      </div>
                    </div>
                    
                    <button 
                      onClick={() => removeFromCart(item.id, item.selectedSize)}
                      className="inline-flex items-center text-xs text-[#877F74] hover:text-red-600 dark:hover:text-red-400 transition-colors p-1"
                    >
                      <Trash2 size={13} className="mr-1" />
                      <span>Remove</span>
                    </button>
                  </div>
                </div>
              </div>
            );
          })}
          
          <div className="flex justify-end pt-3">
            <button 
              onClick={clearCart}
              className="text-xs text-[#877F74] hover:text-red-600 transition-colors underline underline-offset-2"
            >
              Empty entire cart
            </button>
          </div>
        </div>

        {/* Order Summary Card */}
        <div className="w-full lg:w-1/3">
          <div className="bg-[#FFFFFF] dark:bg-[#1A1A20] rounded border border-[#EDE4D8] dark:border-[#2A2A33] p-6 sticky top-24 shadow-sm space-y-5">
            <h2 className="font-serif font-bold text-lg text-[#1C1A18] dark:text-[#F5F3EF] pb-3 border-b border-[#EDE4D8] dark:border-[#2A2A33]">
              Order Summary
            </h2>
            
            <div className="space-y-3 text-xs text-[#575047] dark:text-[#CBC4B8]">
              <div className="flex justify-between">
                <span>Items Subtotal ({itemCount})</span>
                <span className="font-medium text-[#1C1A18] dark:text-[#F5F3EF]">₹{subtotal.toLocaleString('en-IN')}</span>
              </div>
              <div className="flex justify-between">
                <span>Estimated Packaging & Tax (8%)</span>
                <span className="font-medium text-[#1C1A18] dark:text-[#F5F3EF]">₹{tax.toLocaleString('en-IN')}</span>
              </div>
              <div className="flex justify-between">
                <span>Standard Delivery</span>
                <span className="font-medium text-[#2E7D32] dark:text-green-400">FREE</span>
              </div>
            </div>
            
            {savings > 0 && (
              <div className="bg-[#FAF6EE] dark:bg-[#121215] border border-[#DCD0BF] dark:border-[#363644] rounded p-3 text-xs text-[#575047] dark:text-[#CBC4B8]">
                <span className="font-semibold text-[#2E7D32] dark:text-green-400 block mb-0.5">
                  Promotional Savings: ₹{savings.toLocaleString('en-IN')}
                </span>
                <span>You scored publisher discounts on your selected volumes.</span>
              </div>
            )}

            {couponOffersLoading && (
              <p className="text-xs text-[#877F74] dark:text-[#B9ADA3]">Checking available offers…</p>
            )}

            {nextThresholdCoupon && (
              <div className="rounded-lg border border-[#E8C7B7] dark:border-[#5B3528] bg-[#FFF7F2] dark:bg-[#251A17] p-4">
                <div className="flex items-start gap-2">
                  <div className="mt-0.5 text-[#C85A32]">
                    <ShoppingBag size={18} />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-semibold text-[#1C1A18] dark:text-[#F5F3EF]">
                      You're ₹{amountToNextCoupon.toLocaleString('en-IN')} away from {Number(nextThresholdCoupon.percent)}% off
                    </p>
                    <p className="mt-1 text-xs leading-relaxed text-[#6F6259] dark:text-[#CFC2B7]">
                      Add another item to reach ₹{Number(nextThresholdCoupon.minOrderAmount).toLocaleString('en-IN')} and unlock
                      {' '}{Number(nextThresholdCoupon.percent)}% off
                      {nextThresholdCoupon.code ? ` with ${nextThresholdCoupon.code}` : ''}.
                    </p>
                    <div
                      className="mt-3 h-2 overflow-hidden rounded-full bg-[#E9DCD4] dark:bg-[#49352E]"
                      role="progressbar"
                      aria-label="Progress toward next coupon"
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={Math.round(progressToNextCoupon)}
                    >
                      <div
                        className="h-full rounded-full bg-[#C85A32] transition-all"
                        style={{ width: `${progressToNextCoupon}%` }}
                      />
                    </div>
                    <div className="mt-1.5 flex justify-between gap-2 text-[11px] text-[#877F74] dark:text-[#B9ADA3]">
                      <span>Cart: ₹{subtotal.toLocaleString('en-IN')}</span>
                      <span>Target: ₹{Number(nextThresholdCoupon.minOrderAmount).toLocaleString('en-IN')}</span>
                    </div>
                    <Link
                      to="/books"
                      className="mt-3 inline-flex items-center gap-1 text-xs font-semibold text-[#B84D29] hover:text-[#91391D] dark:text-[#F08A61] dark:hover:text-[#FFAA86]"
                    >
                      Find something to add <ArrowRight size={13} />
                    </Link>
                  </div>
                </div>
              </div>
            )}

            {!nextThresholdCoupon && bestEligibleThresholdCoupon && (
              <div className="rounded-lg border border-[#B8D9BC] dark:border-[#285335] bg-[#F1FAF1] dark:bg-[#142319] p-3 text-xs">
                <p className="font-semibold text-[#246B32] dark:text-green-300">
                  Great! Your cart qualifies for {Number(bestEligibleThresholdCoupon.percent)}% off
                  {bestEligibleThresholdCoupon.code ? ` with ${bestEligibleThresholdCoupon.code}` : ''}.
                </p>
                <p className="mt-1 text-[#456A4A] dark:text-[#B8D9BC]">
                  Apply the coupon at checkout to claim the offer.
                </p>
              </div>
            )}

            <div className="border-t border-[#EDE4D8] dark:border-[#2A2A33] pt-4">
              <div className="flex justify-between items-baseline mb-4">
                <span className="font-serif font-bold text-base text-[#1C1A18] dark:text-[#F5F3EF]">Estimated Total</span>
                <span className="font-serif font-bold text-2xl text-[#C85A32] dark:text-[#E06F45]">
                  ₹{total.toLocaleString('en-IN')}
                </span>
              </div>

              <button 
                onClick={() => navigate('/checkout')}
                className="w-full py-3 bg-[#1C1A18] hover:bg-[#2E2A27] text-[#FAF6EE] dark:bg-[#FAF6EE] dark:hover:bg-[#FFFFFF] dark:text-[#1C1A18] text-xs font-semibold uppercase tracking-wider rounded flex items-center justify-center gap-2 transition-colors shadow-sm"
              >
                <span>Proceed to Checkout</span>
                <ArrowRight size={14} />
              </button>
            </div>
            
            <div className="pt-2 text-center">
              <Link 
                to="/books" 
                className="text-xs text-[#877F74] hover:text-[#C85A32] transition-colors inline-block"
              >
                &larr; Continue browsing catalog
              </Link>
            </div>
          </div>
        </div>
      </div>

      {/* Cross-sell Recommendations */}
      {recommendations.length > 0 && (
        <section className="mt-20 pt-10 border-t border-[#DCD0BF]/70 dark:border-[#2A2A33]">
          <div className="mb-6">
            <h2 className="font-serif text-2xl font-bold text-[#1C1A18] dark:text-[#F5F3EF]">
              Readers Also Considered
            </h2>
            <p className="text-xs sm:text-sm text-[#877F74] dark:text-[#8E887E] mt-0.5">
              Popular additions to complement your reading list
            </p>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6">
            {recommendations.map(book => (
              <BookCard key={book.id} book={book} />
            ))}
          </div>
        </section>
      )}
    </div>
  );
};

export default Cart;
