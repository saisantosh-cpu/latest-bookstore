import { useContext } from 'react';
import { CouponContext } from '../context/CouponContext';

export const useCoupons = () => useContext(CouponContext);