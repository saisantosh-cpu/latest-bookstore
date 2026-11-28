import React, { useState, useEffect, useRef } from 'react';
import { Link, useNavigate, useLocation } from 'react-router-dom';
import { businessInfo } from '../data/businessInfo';
import {  
  ShoppingBag, 
  User, 
  Sun, 
  Moon, 
  LogOut, 
  Shield, 
  Heart, 
  Menu, 
  X, 
  Search,
  ArrowRight,
  Package,
  Truck
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useCart } from '../hooks/useCart';
import { useTheme } from '../context/ThemeContext';
import { useWishlist } from '../context/WishlistContext';
import { catalogNavigation } from '../data/catalog';

const Navbar = () => {
  const { user, logout, isAdmin } = useAuth();
  const { getCartCount } = useCart();
  const { wishlist } = useWishlist();
  const { isDarkMode, toggleTheme } = useTheme();
  const navigate = useNavigate();
  const location = useLocation();

  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const [isProfileOpen, setIsProfileOpen] = useState(false);
  const [isCategoryOpen, setIsCategoryOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  
  const profileRef = useRef(null);
  const mobileMenuRef = useRef(null);
  const categoryMenuRef = useRef(null);

  // Close dropdowns on outside click or escape key
  useEffect(() => {
    const handleClickOutside = (event) => {
      if (profileRef.current && !profileRef.current.contains(event.target)) {
        setIsProfileOpen(false);
      }
      if (mobileMenuRef.current && !mobileMenuRef.current.contains(event.target) && !event.target.closest('#mobile-menu-toggle')) {
        setIsMobileMenuOpen(false);
      }
      if (categoryMenuRef.current && !categoryMenuRef.current.contains(event.target)) {
        setIsCategoryOpen(false);
      }
    };

    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        setIsProfileOpen(false);
        setIsMobileMenuOpen(false);
        categoryMenuRef.current?.removeAttribute('open');
        setIsCategoryOpen(false);
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, []);

  // Keep the navbar search in sync with the catalog URL.
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    setSearchQuery(params.get('search') || '');
  }, [location.search]);

  // Close transient menus after navigation.
  useEffect(() => {
    setIsMobileMenuOpen(false);
    setIsProfileOpen(false);
    setIsSearchOpen(false);
  }, [location.pathname]);

  const handleSearchSubmit = (e) => {
    e.preventDefault();
    // Search always checks the ENTIRE catalog, regardless of which category
    // page you're currently browsing — so a search for something outside
    // the current section still finds it instead of coming up empty.
    if (searchQuery.trim()) {
      navigate(`/books?search=${encodeURIComponent(searchQuery.trim())}`);
      setIsMobileMenuOpen(false);
      setIsSearchOpen(false);
    } else {
      navigate('/books');
      setIsSearchOpen(false);
    }
  };

  const handleLogout = () => {
    logout();
    setIsProfileOpen(false);
    navigate('/');
  };

  const isActive = (path) => location.pathname === path;

  const cartCount = getCartCount();
  const wishlistCount = wishlist.length;

  return (
    <header className="sticky top-0 z-50 bg-[#FAF6EE]/95 dark:bg-[#121215]/95 backdrop-blur-md border-b border-[#E8DFC8]/60 dark:border-[#2A2A33]">
      {/* Editorial announcement strip */}
      <div className="hidden sm:block border-b border-[#E8DFC8]/40 dark:border-[#22222B] px-4 sm:px-6 lg:px-8 py-1.5 text-[10px] sm:text-[11px] uppercase tracking-[0.12em] text-[#78716C] dark:text-[#A8A29E]">
        <div className="mx-auto flex max-w-[1600px] items-center justify-between gap-4">
          <span>Curated Contemporary &amp; Classic Books</span>
          <div className="flex items-center gap-3 lg:gap-6">
            <span className="hidden md:inline">Free Shipping on Orders Over ₹999</span>
            <span className="font-semibold text-[#C85A32]">Independent Bookseller</span>
          </div>
        </div>
      </div>

      <div className="mx-auto max-w-[1600px] px-3 sm:px-6 lg:px-8">
        {/* Main row: logo, one search field, actions */}
        <div className="flex min-h-[76px] items-center gap-3 sm:gap-5 py-3">
          <button
            id="mobile-menu-toggle"
            type="button"
            className="lg:hidden shrink-0 rounded-lg p-2 -ml-2 text-[#575047] hover:bg-[#F2EAE0] dark:text-[#CBC4B8] dark:hover:bg-[#22222B]"
            onClick={() => setIsMobileMenuOpen((open) => !open)}
            aria-label={isMobileMenuOpen ? 'Close menu' : 'Open menu'}
            aria-expanded={isMobileMenuOpen}
          >
            {isMobileMenuOpen ? <X size={23} /> : <Menu size={23} />}
          </button>

          <Link to="/" className="group flex min-w-0 shrink-0 flex-col outline-none">
            <span className="whitespace-nowrap font-serif text-[19px] font-bold tracking-tight text-[#1C1A18] transition-colors group-hover:text-[#C85A32] dark:text-[#F5F3EF] sm:text-2xl lg:text-[29px]">
              {businessInfo.storeName}
            </span>
            <span className="-mt-0.5 hidden text-[9px] font-semibold uppercase tracking-[0.25em] text-[#877F74] dark:text-[#8E887E] sm:block">
              {businessInfo.establishedText}
            </span>
          </Link>

          {/* Single search input on desktop */}
          <form onSubmit={handleSearchSubmit} className="relative mx-auto hidden w-full max-w-[440px] flex-1 lg:block">
            <Search className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-[#877F74] dark:text-[#8E887E]" size={18} />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search books, authors, ISBN..."
              aria-label="Search books, authors, ISBN, and stationery"
              className="w-full rounded-lg border border-[#DCD0BF] bg-white py-3 pl-11 pr-10 text-sm text-[#1C1A18] outline-none transition focus:border-[#C85A32] focus:ring-2 focus:ring-[#C85A32]/15 dark:border-[#363644] dark:bg-[#1A1A20] dark:text-[#F5F3EF] dark:placeholder-[#8E887E]"
            />
            {searchQuery && <button type="button" onClick={() => { setSearchQuery(''); if (location.pathname === '/books' && location.search) navigate('/books'); }} aria-label="Clear search" className="absolute right-3 top-1/2 -translate-y-1/2 text-[#877F74] hover:text-[#C85A32]"><X size={16} /></button>}
          </form>

          {/* Actions */}
          <div className="ml-auto flex shrink-0 items-center gap-0.5 sm:gap-2">
            {/* Mobile search toggle; opens the same single search experience below */}
            <button type="button" onClick={() => setIsSearchOpen((open) => !open)} className="rounded-lg p-2 text-[#575047] hover:bg-[#F2EAE0] dark:text-[#CBC4B8] dark:hover:bg-[#22222B] lg:hidden" aria-label="Open search" aria-expanded={isSearchOpen}>
              {isSearchOpen ? <X size={20} /> : <Search size={20} />}
            </button>
            <button type="button" onClick={toggleTheme} className="rounded-lg p-2 text-[#575047] transition hover:bg-[#F2EAE0] hover:text-[#C85A32] dark:text-[#CBC4B8] dark:hover:bg-[#22222B]" aria-label={isDarkMode ? 'Switch to light mode' : 'Switch to dark mode'} title={isDarkMode ? 'Light Mode' : 'Dark Mode'}>
              {isDarkMode ? <Sun size={19} /> : <Moon size={19} />}
            </button>
            <Link to="/profile?tab=wishlist" className="relative rounded-lg p-2 text-[#575047] transition hover:bg-[#F2EAE0] hover:text-[#C85A32] dark:text-[#CBC4B8] dark:hover:bg-[#22222B]" aria-label={`Wishlist (${wishlistCount} items)`} title="Wishlist">
              <Heart size={20} className={wishlistCount ? 'fill-[#C85A32] text-[#C85A32]' : ''} />
              {wishlistCount > 0 && <span className="absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-[#C85A32] px-1 text-[10px] font-bold text-white">{wishlistCount}</span>}
            </Link>
            <Link to="/cart" className="relative rounded-lg p-2 text-[#575047] transition hover:bg-[#F2EAE0] hover:text-[#C85A32] dark:text-[#CBC4B8] dark:hover:bg-[#22222B]" aria-label={`Cart (${cartCount} items)`} title="Shopping Cart">
              <ShoppingBag size={20} />
              {cartCount > 0 && <span className="absolute -right-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-[#1C1A18] px-1 text-[10px] font-bold text-white dark:bg-[#FAF6EE] dark:text-[#1C1A18]">{cartCount}</span>}
            </Link>
            <div className="relative" ref={profileRef}>
              {user ? <>
                <button type="button" onClick={() => setIsProfileOpen((open) => !open)} className="ml-1 flex h-9 w-9 items-center justify-center rounded-lg bg-[#1C1A18] text-sm font-bold text-[#FAF6EE] transition hover:bg-[#C85A32] dark:bg-[#FAF6EE] dark:text-[#1C1A18]" aria-label="User account menu" aria-expanded={isProfileOpen}>
                  {user.name ? user.name.charAt(0).toUpperCase() : 'U'}
                </button>
                {isProfileOpen && <div className="absolute right-0 z-50 mt-2 w-60 rounded-xl border border-[#DCD0BF] bg-white py-1.5 font-sans shadow-xl dark:border-[#363644] dark:bg-[#1A1A20]">
                  <div className="border-b border-[#EDE4D8] px-4 py-3 dark:border-[#2A2A33]"><p className="truncate text-sm font-semibold text-[#1C1A18] dark:text-[#F5F3EF]">{user.name}</p><p className="mt-0.5 truncate text-xs text-[#877F74]">{user.email}</p></div>
                  <Link to="/profile?tab=profile" onClick={() => setIsProfileOpen(false)} className="flex items-center gap-3 px-4 py-2.5 text-sm text-[#575047] hover:bg-[#F2EAE0] hover:text-[#C85A32] dark:text-[#CBC4B8] dark:hover:bg-[#22222B]"><User size={16} />My Profile</Link>
                  <Link to="/profile?tab=orders" onClick={() => setIsProfileOpen(false)} className="flex items-center gap-3 px-4 py-2.5 text-sm text-[#575047] hover:bg-[#F2EAE0] hover:text-[#C85A32] dark:text-[#CBC4B8] dark:hover:bg-[#22222B]"><Package size={16} />Order History</Link>
                  <Link to="/track-order" onClick={() => setIsProfileOpen(false)} className="flex items-center gap-3 px-4 py-2.5 text-sm text-[#575047] hover:bg-[#F2EAE0] hover:text-[#C85A32] dark:text-[#CBC4B8] dark:hover:bg-[#22222B]"><Truck size={16} />Track Order</Link>
                  <Link to="/profile?tab=wishlist" onClick={() => setIsProfileOpen(false)} className="flex items-center gap-3 px-4 py-2.5 text-sm text-[#575047] hover:bg-[#F2EAE0] hover:text-[#C85A32] dark:text-[#CBC4B8] dark:hover:bg-[#22222B]"><Heart size={16} />My Wishlist</Link>
                  {isAdmin && <Link to="/admin/dashboard" onClick={() => setIsProfileOpen(false)} className="flex items-center gap-3 px-4 py-2.5 text-sm font-medium text-[#C85A32] hover:bg-[#F2EAE0] dark:hover:bg-[#22222B]"><Shield size={16} />Admin Dashboard</Link>}
                  <div className="my-1 border-t border-[#EDE4D8] dark:border-[#2A2A33]" />
                  <button type="button" onClick={handleLogout} className="flex w-full items-center gap-3 px-4 py-2.5 text-left text-sm text-[#877F74] hover:bg-[#F2EAE0] hover:text-red-600 dark:hover:bg-[#22222B]"><LogOut size={16} />Sign out</button>
                </div>}
              </> : <Link to="/login" className="ml-1 inline-flex items-center gap-1.5 rounded-lg bg-[#1C1A18] px-3 py-2 text-xs font-semibold uppercase tracking-wide text-white dark:bg-[#FAF6EE] dark:text-[#1C1A18]"><User size={15} /><span className="hidden sm:inline">Sign in</span></Link>}
            </div>
          </div>
        </div>

        {/* Mobile search is collapsed by default; still the same single search feature */}
        {isSearchOpen && <form onSubmit={handleSearchSubmit} className="relative mb-3 w-full lg:hidden">
          <Search className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-[#877F74]" size={18} />
          <input autoFocus type="search" value={searchQuery} onChange={(e) => setSearchQuery(e.target.value)} placeholder="Search books, authors, ISBN..." aria-label="Search books, authors, ISBN, and stationery" className="w-full rounded-lg border border-[#DCD0BF] bg-white py-3 pl-11 pr-10 text-sm text-[#1C1A18] outline-none focus:border-[#C85A32] dark:border-[#363644] dark:bg-[#1A1A20] dark:text-[#F5F3EF]" />
          {searchQuery && <button type="button" onClick={() => setSearchQuery('')} aria-label="Clear search" className="absolute right-3 top-1/2 -translate-y-1/2 text-[#877F74]"><X size={16} /></button>}
        </form>}

        {/* Desktop navigation sits on its own compact row to prevent overlap */}
        <nav className="hidden min-h-12 items-center justify-center gap-7 border-t border-[#E8DFC8]/50 text-sm font-medium text-[#575047] dark:border-[#2A2A33] dark:text-[#CBC4B8] lg:flex">
          <Link to="/" className={`border-b-2 py-3 transition-colors ${isActive('/') ? 'border-[#C85A32] font-semibold text-[#1C1A18] dark:text-[#F5F3EF]' : 'border-transparent hover:text-[#C85A32]'}`}>Home</Link>
          <div ref={categoryMenuRef} className="relative py-3" onMouseEnter={() => setIsCategoryOpen(true)} onMouseLeave={() => setIsCategoryOpen(false)}>
            <button type="button" onClick={() => setIsCategoryOpen((open) => !open)} aria-expanded={isCategoryOpen} className="flex items-center gap-1 border-b-2 border-transparent transition-colors hover:text-[#C85A32]">Shop by Category <span aria-hidden="true">⌄</span></button>
            {isCategoryOpen && <div onClick={() => setIsCategoryOpen(false)} className="absolute left-0 top-full z-50 grid max-h-[70vh] w-[min(34rem,90vw)] grid-cols-2 gap-4 overflow-y-auto rounded-xl border border-[#DCD0BF] bg-white p-5 shadow-xl dark:border-[#363644] dark:bg-[#1A1A20] sm:grid-cols-3">
              {catalogNavigation.map((group) => <div key={group.label}><Link to={group.to} className="mb-2 block font-serif font-bold text-[#1C1A18] hover:text-[#C85A32] dark:text-[#F5F3EF]">{group.label}</Link><div className="space-y-2">{group.children?.map((item) => <React.Fragment key={item.to}><Link to={item.to} className="block text-xs text-[#575047] hover:text-[#C85A32] dark:text-[#CBC4B8]">{item.label}</Link>{item.children?.map((child) => <Link key={child.to} to={child.to} className="block pl-3 text-[11px] text-[#877F74] hover:text-[#C85A32]">{child.label}</Link>)}</React.Fragment>)}</div></div>)}
            </div>}
          </div>
          <Link to="/books" className={`border-b-2 py-3 transition-colors ${location.pathname.startsWith('/books') ? 'border-[#C85A32] font-semibold text-[#1C1A18] dark:text-[#F5F3EF]' : 'border-transparent hover:text-[#C85A32]'}`}>Books Catalog</Link>
          <Link to="/contact" className={`border-b-2 py-3 transition-colors ${isActive('/contact') ? 'border-[#C85A32] font-semibold text-[#1C1A18] dark:text-[#F5F3EF]' : 'border-transparent hover:text-[#C85A32]'}`}>Contact Us</Link>
        </nav>
      </div>

      {/* Mobile navigation drawer */}
      {isMobileMenuOpen && <div ref={mobileMenuRef} className="border-t border-[#DCD0BF] bg-[#FAF6EE] px-4 py-3 font-sans dark:border-[#363644] dark:bg-[#121215] lg:hidden">
        <div className="space-y-1">
          <Link to="/" onClick={() => setIsMobileMenuOpen(false)} className={`flex items-center justify-between rounded-lg px-3 py-3 text-sm ${isActive('/') ? 'bg-[#F2EAE0] font-semibold text-[#C85A32] dark:bg-[#22222B]' : 'text-[#575047] dark:text-[#CBC4B8]'}`}>Home <ArrowRight size={15} /></Link>
          <details className="rounded-lg px-3 py-3 text-sm text-[#575047] dark:text-[#CBC4B8]"><summary className="cursor-pointer font-medium">Shop by Category</summary><div className="mt-3 space-y-3 border-l border-[#DCD0BF] pl-3 dark:border-[#363644]">{catalogNavigation.map((group) => <div key={group.label}><Link to={group.to} onClick={() => setIsMobileMenuOpen(false)} className="block font-semibold">{group.label}</Link>{group.children?.map((item) => <React.Fragment key={item.to}><Link to={item.to} onClick={() => setIsMobileMenuOpen(false)} className="mt-2 block text-sm">{item.label}</Link>{item.children?.map((child) => <Link key={child.to} to={child.to} onClick={() => setIsMobileMenuOpen(false)} className="mt-1 block pl-3 text-xs text-[#877F74]">{child.label}</Link>)}</React.Fragment>)}</div>)}</div></details>
          <Link to="/books" onClick={() => setIsMobileMenuOpen(false)} className="flex items-center justify-between rounded-lg px-3 py-3 text-sm text-[#575047] dark:text-[#CBC4B8]">Books Catalog <ArrowRight size={15} /></Link>
          <Link to="/contact" onClick={() => setIsMobileMenuOpen(false)} className="flex items-center justify-between rounded-lg px-3 py-3 text-sm text-[#575047] dark:text-[#CBC4B8]">Contact Us <ArrowRight size={15} /></Link>
          <Link to="/cart" onClick={() => setIsMobileMenuOpen(false)} className="flex items-center justify-between rounded-lg px-3 py-3 text-sm text-[#575047] dark:text-[#CBC4B8]">Cart {cartCount > 0 && <span className="rounded-full bg-[#C85A32] px-2 py-0.5 text-xs text-white">{cartCount}</span>}</Link>
          {user && <Link to="/profile?tab=orders" onClick={() => setIsMobileMenuOpen(false)} className="block rounded-lg px-3 py-3 text-sm text-[#575047] dark:text-[#CBC4B8]">Order History</Link>}
          {!user && <Link to="/login" onClick={() => setIsMobileMenuOpen(false)} className="mt-2 flex items-center justify-center gap-2 rounded-lg bg-[#1C1A18] py-3 text-sm font-semibold text-white dark:bg-[#FAF6EE] dark:text-[#1C1A18]"><User size={16} />Sign In / Create Account</Link>}
        </div>
      </div>}
    </header>
  );
};

export default Navbar;
