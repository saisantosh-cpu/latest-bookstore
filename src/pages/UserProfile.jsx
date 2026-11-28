import React, { useState, useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { useWishlist } from '../context/WishlistContext';
import { useCart } from '../hooks/useCart';
import { useOrders } from '../context/OrderContext';

import {
  User,
  Package,
  Heart,
  ShoppingBag,
  MapPin,
  Phone,
  Mail,
  Calendar,
  CreditCard,
  XCircle,
  ChevronDown,
  ChevronUp,
  LogOut,
} from 'lucide-react';

import StatusBadge from '../components/StatusBadge';
import OrderStatusTimeline from '../components/OrderStatusTimeline';

const VALID_TABS = ['profile', 'orders', 'wishlist'];

const formatOrderDate = (createdAt) => {
  if (!createdAt) return '—';

  // Firestore Timestamp
  if (createdAt?.toDate) {
    return createdAt
      .toDate()
      .toLocaleDateString('en-IN', {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
      });
  }

  // JavaScript Date
  if (createdAt instanceof Date) {
    return createdAt.toLocaleDateString('en-IN', {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    });
  }

  // String date
  if (typeof createdAt === 'string') {
    const parsedDate = new Date(createdAt);

    if (!Number.isNaN(parsedDate.getTime())) {
      return parsedDate.toLocaleDateString('en-IN', {
        year: 'numeric',
        month: 'short',
        day: 'numeric',
      });
    }

    return createdAt;
  }

  return '—';
};
const getOrderAddress = (order) => {
  const shippingAddress = order?.shippingAddress || {};

  return {
    name:
      shippingAddress.name ||
      shippingAddress.fullName ||
      order?.name ||
      order?.fullName ||
      '—',

    address:
      shippingAddress.address ||
      shippingAddress.street ||
      order?.address ||
      '—',

    city:
      shippingAddress.city ||
      order?.city ||
      '—',

    state:
      shippingAddress.state ||
      order?.state ||
      '',

    zip:
      shippingAddress.zip ||
      shippingAddress.pincode ||
      shippingAddress.postalCode ||
      order?.zip ||
      order?.pincode ||
      '—',

    phone:
      shippingAddress.phone ||
      order?.phone ||
      '—',

    email:
      shippingAddress.email ||
      order?.email ||
      '—',
  };
};

const Profile = () => {
  const location = useLocation();
  const { user, logout } = useAuth();
  const { wishlist = [] } = useWishlist();
  const { cartItems = [] } = useCart();

  const {
    orders: allOrders = [],
    updateOrderStatus,
  } = useOrders();

  const requestedTab = new URLSearchParams(location.search).get('tab');
  const [activeTab, setActiveTab] = useState(
    VALID_TABS.includes(requestedTab) ? requestedTab : 'profile'
  );

  useEffect(() => {
    setActiveTab(VALID_TABS.includes(requestedTab) ? requestedTab : 'profile');
  }, [requestedTab]);
  const [expandedOrder, setExpandedOrder] = useState(null);
  const [showCancelConfirm, setShowCancelConfirm] = useState(null);

  // OrderContext already loads only this user's orders (queried by uid and
  // enforced by Firestore rules), so no extra email filtering is needed.
  // Filtering by email broke whenever the shipping email typed at checkout
  // differed from the account email.
  const orders = allOrders;

  const tabs = [
    {
      id: 'profile',
      label: 'Profile',
      icon: User,
    },
    {
      id: 'orders',
      label: 'Order History',
      icon: Package,
    },
    {
      id: 'wishlist',
      label: 'Wishlist',
      icon: Heart,
    },
  ];

  const handleLogout = async () => {
    try {
      await logout();
    } catch (error) {
      console.error('Logout failed:', error);
    }
  };

  const toggleOrder = (orderId) => {
    setExpandedOrder((current) =>
      current === orderId ? null : orderId
    );
  };

  const handleCancelOrder = async (orderId) => {
    try {
      await updateOrderStatus(orderId, 'cancelled');
      setShowCancelConfirm(null);
    } catch (error) {
      console.error('Failed to cancel order:', error);
    }
  };

  const getStatus = (status) => {
    return (status || 'pending').toString().toLowerCase();
  };

  const getPaymentStatus = (status) => {
    return (status || 'pending').toString().toLowerCase();
  };

  const canCancelOrder = (status) => {
    const normalizedStatus = getStatus(status);

    return (
      normalizedStatus !== 'cancelled' &&
      normalizedStatus !== 'delivered' &&
      normalizedStatus !== 'completed'
    );
  };

  return (
    <div className="min-h-screen bg-[#FAF6EE] dark:bg-[#0E0E11] text-[#1C1A18] dark:text-[#F5F3EF]">
      <div className="max-w-6xl mx-auto px-4 py-8">

        {/* PAGE HEADER */}
        <div className="mb-8">
          <h1 className="text-3xl md:text-4xl font-bold">
            My Account
          </h1>

          <p className="mt-2 text-gray-600 dark:text-gray-400">
            Manage your profile, orders and wishlist.
          </p>
        </div>

        {/* TABS */}
        <div className="flex flex-wrap gap-2 mb-8 border-b border-[#DCD0BF] dark:border-[#363644]">
          {tabs.map((tab) => {
            const Icon = tab.icon;
            const isActive = activeTab === tab.id;

            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`
                  flex items-center gap-2 px-4 py-3
                  border-b-2 transition-colors
                  ${
                    isActive
                      ? 'border-[#C85A32] text-[#C85A32]'
                      : 'border-transparent text-gray-600 dark:text-gray-400 hover:text-[#C85A32]'
                  }
                `}
              >
                <Icon size={18} />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </div>

        {/* PROFILE TAB */}
        {activeTab === 'profile' && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">

            {/* USER INFORMATION */}
            <div className="bg-white dark:bg-[#17171B] rounded-xl p-6 shadow-sm border border-[#E5DAC9] dark:border-[#2B2B32]">
              <div className="flex items-center gap-3 mb-6">
                <div className="w-11 h-11 rounded-full bg-[#C85A32] text-white flex items-center justify-center">
                  <User size={22} />
                </div>

                <div>
                  <h2 className="text-xl font-semibold">
                    Personal Information
                  </h2>

                  <p className="text-sm text-gray-500 dark:text-gray-400">
                    Your account details
                  </p>
                </div>
              </div>

              <div className="space-y-5">

                {/* NAME */}
                <div className="flex items-start gap-3">
                  <User
                    size={18}
                    className="mt-1 text-[#C85A32]"
                  />

                  <div>
                    <p className="text-sm text-gray-500 dark:text-gray-400">
                      Name
                    </p>

                    <p className="font-medium">
                      {user?.displayName || 'Not provided'}
                    </p>
                  </div>
                </div>

                {/* EMAIL */}
                <div className="flex items-start gap-3">
                  <Mail
                    size={18}
                    className="mt-1 text-[#C85A32]"
                  />

                  <div>
                    <p className="text-sm text-gray-500 dark:text-gray-400">
                      Email
                    </p>

                    <p className="font-medium break-all">
                      {user?.email || 'Not provided'}
                    </p>
                  </div>
                </div>

                {/* PHONE */}
                <div className="flex items-start gap-3">
                  <Phone
                    size={18}
                    className="mt-1 text-[#C85A32]"
                  />

                  <div>
                    <p className="text-sm text-gray-500 dark:text-gray-400">
                      Phone
                    </p>

                    <p className="font-medium">
                      {user?.phoneNumber || 'Not provided'}
                    </p>
                  </div>
                </div>

              </div>

              <button
                type="button"
                onClick={handleLogout}
                className="mt-8 flex items-center justify-center gap-2 w-full px-4 py-3 rounded-lg bg-red-50 dark:bg-red-950/30 text-red-600 dark:text-red-400 hover:bg-red-100 dark:hover:bg-red-950/50 transition-colors"
              >
                <LogOut size={18} />
                Logout
              </button>
            </div>

            {/* ACCOUNT SUMMARY */}
            <div className="bg-white dark:bg-[#17171B] rounded-xl p-6 shadow-sm border border-[#E5DAC9] dark:border-[#2B2B32]">
              <h2 className="text-xl font-semibold mb-6">
                Account Summary
              </h2>

              <div className="grid grid-cols-2 gap-4">

                <div className="rounded-lg bg-[#FAF6EE] dark:bg-[#121215] p-5">
                  <Package
                    size={22}
                    className="text-[#C85A32] mb-2"
                  />

                  <p className="text-2xl font-bold">
                    {orders.length}
                  </p>

                  <p className="text-sm text-gray-500 dark:text-gray-400">
                    Orders
                  </p>
                </div>

                <div className="rounded-lg bg-[#FAF6EE] dark:bg-[#121215] p-5">
                  <Heart
                    size={22}
                    className="text-[#C85A32] mb-2"
                  />

                  <p className="text-2xl font-bold">
                    {wishlist.length}
                  </p>

                  <p className="text-sm text-gray-500 dark:text-gray-400">
                    Wishlist
                  </p>
                </div>

                <div className="rounded-lg bg-[#FAF6EE] dark:bg-[#121215] p-5">
                  <ShoppingBag
                    size={22}
                    className="text-[#C85A32] mb-2"
                  />

                  <p className="text-2xl font-bold">
                    {cartItems.length}
                  </p>

                  <p className="text-sm text-gray-500 dark:text-gray-400">
                    Cart Items
                  </p>
                </div>

              </div>
            </div>

          </div>
        )}

        {/* ORDER HISTORY TAB */}
        {activeTab === 'orders' && (
          <div>

            <div className="mb-6">
              <h2 className="text-2xl font-semibold">
                Order History
              </h2>

              <p className="text-gray-500 dark:text-gray-400 mt-1">
                View your previous orders and their status.
              </p>
            </div>

            {/* NO ORDERS */}
            {orders.length === 0 ? (
              <div className="bg-white dark:bg-[#17171B] rounded-xl p-10 text-center border border-[#E5DAC9] dark:border-[#2B2B32]">

                <Package
                  size={48}
                  className="mx-auto mb-4 text-gray-400"
                />

                <h3 className="text-xl font-semibold mb-2">
                  No orders yet
                </h3>

                <p className="text-gray-500 dark:text-gray-400">
                  Your placed orders will appear here.
                </p>

              </div>
            ) : (
              <div className="space-y-4">

                {orders.map((order) => {
                  const orderId =
                    order?.id ||
                    order?.orderId ||
                    `order-${Math.random()}`;

                  const displayOrderId =
                    order?.orderId ||
                    order?.id ||
                    '—';

                  const status = getStatus(order?.status);

                  const paymentStatus = getPaymentStatus(
                    order?.paymentStatus
                  );

                  const address = getOrderAddress(order);

                  const items = Array.isArray(order?.items)
                    ? order.items
                    : [];

                  const isExpanded =
                    expandedOrder === orderId;

                  return (
                    <div
                      key={orderId}
                      className="bg-white dark:bg-[#17171B] rounded-xl border border-[#E5DAC9] dark:border-[#2B2B32] overflow-hidden"
                    >

                      {/* ORDER HEADER */}
                      <button
                        type="button"
                        onClick={() => toggleOrder(orderId)}
                        className="w-full text-left p-5 hover:bg-[#FAF6EE] dark:hover:bg-[#121215] transition-colors"
                      >

                        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">

                          <div>
                            <div className="flex flex-wrap items-center gap-3 mb-2">

                              <span className="font-semibold">
                                Order #{displayOrderId}
                              </span>

                              <StatusBadge status={status} />

                            </div>

                            <div className="flex flex-wrap gap-4 text-sm text-gray-500 dark:text-gray-400">

                              <span className="flex items-center gap-1">
                                <Calendar size={15} />

                                Placed on{' '}
                                {formatOrderDate(
                                  order?.createdAt ||
                                  order?.date
                                )}
                              </span>

                              <span>
                                {items.length}{' '}
                                {items.length === 1
                                  ? 'item'
                                  : 'items'}
                              </span>

                            </div>
                          </div>

                          <div className="flex items-center gap-4">

                            <div className="text-right">
                              <p className="text-sm text-gray-500 dark:text-gray-400">
                                Total
                              </p>

                              <p className="font-bold text-lg">
                                ₹
                                {Number(
                                  order?.total || 0
                                ).toFixed(2)}
                              </p>
                            </div>

                            {isExpanded ? (
                              <ChevronUp size={20} />
                            ) : (
                              <ChevronDown size={20} />
                            )}

                          </div>

                        </div>

                      </button>

                      {/* EXPANDED ORDER */}
                      {isExpanded && (
                        <div className="border-t border-[#E5DAC9] dark:border-[#2B2B32] p-5 space-y-6">

                          {/* STATUS TIMELINE */}
                          <div>
                            <h3 className="font-semibold mb-4">
                              Order Status
                            </h3>

                            <OrderStatusTimeline
                              status={status}
                            />
                          </div>

                          {/* ITEMS */}
                          <div>
                            <h3 className="font-semibold mb-4">
                              Items
                            </h3>

                            {items.length === 0 ? (
                              <p className="text-gray-500 dark:text-gray-400">
                                No item details available.
                              </p>
                            ) : (
                              <div className="space-y-3">

                                {items.map((item, index) => (
                                  <div
                                    key={
                                      item?.id ||
                                      item?.bookId ||
                                      index
                                    }
                                    className="flex items-center justify-between gap-4 p-3 rounded-lg bg-[#FAF6EE] dark:bg-[#121215]"
                                  >

                                    <div className="flex items-center gap-3 min-w-0">

                                      {item?.image ? (
                                        <img
                                          src={item.image}
                                          alt={
                                            item?.title ||
                                            'Book'
                                          }
                                          className="w-14 h-16 object-cover rounded"
                                        />
                                      ) : (
                                        <div className="w-14 h-16 rounded bg-gray-200 dark:bg-gray-800 flex items-center justify-center">
                                          <Package
                                            size={20}
                                          />
                                        </div>
                                      )}

                                      <div className="min-w-0">
                                        <p className="font-medium truncate">
                                          {item?.title ||
                                            item?.name ||
                                            'Item'}
                                        </p>

                                        <p className="text-sm text-gray-500 dark:text-gray-400">
                                          Qty:{' '}
                                          {item?.quantity ||
                                            item?.qty ||
                                            1}
                                        </p>
                                      </div>

                                    </div>

                                    <p className="font-semibold whitespace-nowrap">
                                      ₹
                                      {Number(
                                        item?.price || 0
                                      ).toFixed(2)}
                                    </p>

                                  </div>
                                ))}

                              </div>
                            )}
                          </div>

                          {/* DELIVERY ADDRESS */}
                          <div>
                            <h3 className="font-semibold mb-4">
                              Delivery Address
                            </h3>

                            <div className="rounded-lg bg-[#FAF6EE] dark:bg-[#121215] p-4">

                              <div className="flex gap-3">

                                <MapPin
                                  size={20}
                                  className="text-[#C85A32] mt-1 flex-shrink-0"
                                />

                                <div className="space-y-1 text-sm">

                                  <p className="font-semibold">
                                    {address.name}
                                  </p>

                                  <p>
                                    {address.address}
                                  </p>

                                  <p>
                                    {address.city}
                                    {address.state
                                      ? `, ${address.state}`
                                      : ''}{' '}
                                    - {address.zip}
                                  </p>

                                  <p className="flex items-center gap-2">
                                    <Phone size={14} />
                                    {address.phone}
                                  </p>

                                  <p className="flex items-center gap-2 break-all">
                                    <Mail size={14} />
                                    {address.email}
                                  </p>

                                </div>

                              </div>

                            </div>
                          </div>

                          {/* PAYMENT */}
                          <div>
                            <h3 className="font-semibold mb-4">
                              Payment
                            </h3>

                            <div className="rounded-lg bg-[#FAF6EE] dark:bg-[#121215] p-4">

                              <div className="flex flex-wrap items-center justify-between gap-3">

                                <div className="flex items-center gap-3">

                                  <CreditCard
                                    size={20}
                                    className="text-[#C85A32]"
                                  />

                                  <div>
                                    <p className="font-medium">
                                      {order?.paymentMethod ||
                                        'Online Payment'}
                                    </p>

                                    <p className="text-sm text-gray-500 dark:text-gray-400">
                                      Payment status:{' '}
                                      <span className="capitalize">
                                        {paymentStatus}
                                      </span>
                                    </p>
                                  </div>

                                </div>

                                <p className="font-bold">
                                  ₹
                                  {Number(
                                    order?.total || 0
                                  ).toFixed(2)}
                                </p>

                              </div>

                            </div>
                          </div>

                          {/* ACTIONS */}
                          <div className="flex flex-wrap gap-3">

                            {canCancelOrder(status) && (
                              <button
                                type="button"
                                onClick={() =>
                                  setShowCancelConfirm(
                                    orderId
                                  )
                                }
                                className="flex items-center gap-2 px-4 py-2 rounded-lg border border-red-300 text-red-600 hover:bg-red-50 dark:border-red-800 dark:hover:bg-red-950/30 transition-colors"
                              >
                                <XCircle size={17} />
                                Cancel Order
                              </button>
                            )}

                            {order?.orderId && (
                              <a
                                href={`/invoice/${encodeURIComponent(
                                  order.orderId
                                )}`}
                                className="flex items-center gap-2 px-4 py-2 rounded-lg bg-[#C85A32] text-white hover:bg-[#A94725] transition-colors"
                              >
                                View Invoice
                              </a>
                            )}

                          </div>

                        </div>
                      )}

                    </div>
                  );
                })}

              </div>
            )}

          </div>
        )}

        {/* WISHLIST TAB */}
        {activeTab === 'wishlist' && (
          <div>

            <div className="mb-6">
              <h2 className="text-2xl font-semibold">
                Wishlist
              </h2>

              <p className="text-gray-500 dark:text-gray-400 mt-1">
                Books you've saved for later.
              </p>
            </div>

            {wishlist.length === 0 ? (
              <div className="bg-white dark:bg-[#17171B] rounded-xl p-10 text-center border border-[#E5DAC9] dark:border-[#2B2B32]">

                <Heart
                  size={48}
                  className="mx-auto mb-4 text-gray-400"
                />

                <h3 className="text-xl font-semibold mb-2">
                  Your wishlist is empty
                </h3>

                <p className="text-gray-500 dark:text-gray-400">
                  Add books to your wishlist to see them here.
                </p>

              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-5">

                {wishlist.map((item, index) => (
                  <div
                    key={
                      item?.id ||
                      item?.bookId ||
                      index
                    }
                    className="bg-white dark:bg-[#17171B] rounded-xl overflow-hidden border border-[#E5DAC9] dark:border-[#2B2B32]"
                  >

                    {item?.image && (
                      <img
                        src={item.image}
                        alt={
                          item?.title ||
                          item?.name ||
                          'Book'
                        }
                        className="w-full h-56 object-cover"
                      />
                    )}

                    <div className="p-4">

                      <h3 className="font-semibold">
                        {item?.title ||
                          item?.name ||
                          'Book'}
                      </h3>

                      {item?.price !== undefined && (
                        <p className="mt-2 font-bold">
                          ₹
                          {Number(
                            item.price
                          ).toFixed(2)}
                        </p>
                      )}

                    </div>

                  </div>
                ))}

              </div>
            )}

          </div>
        )}

      </div>

      {/* CANCEL CONFIRMATION MODAL */}
      {showCancelConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">

          <div className="w-full max-w-md bg-white dark:bg-[#17171B] rounded-xl p-6 shadow-xl">

            <h2 className="text-xl font-semibold mb-3">
              Cancel Order?
            </h2>

            <p className="text-gray-600 dark:text-gray-400 mb-6">
              Are you sure you want to cancel this order?
              This action cannot be undone.
            </p>

            <div className="flex justify-end gap-3">

              <button
                type="button"
                onClick={() =>
                  setShowCancelConfirm(null)
                }
                className="px-4 py-2 rounded-lg border border-gray-300 dark:border-gray-700"
              >
                Keep Order
              </button>

              <button
                type="button"
                onClick={() =>
                  handleCancelOrder(
                    showCancelConfirm
                  )
                }
                className="px-4 py-2 rounded-lg bg-red-600 text-white hover:bg-red-700"
              >
                Cancel Order
              </button>

            </div>

          </div>

        </div>
      )}

    </div>
  );
};

export default Profile;