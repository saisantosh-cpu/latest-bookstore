import React, { useRef, useState } from 'react';
import Papa from 'papaparse';
import { Upload, Download } from 'lucide-react';
import { useBooks } from '../hooks/useBooks';
import { useToast } from '../context/ToastContext';

const TEMPLATE_HEADERS = ['title', 'author', 'company', 'price', 'originalPrice', 'discountPercentage', 'gstRate', 'stockQuantity', 'genre', 'productType', 'category', 'subcategory', 'stream', 'exams', 'image', 'description'];

const TEMPLATE_ROWS = [
  ['JEE Physics Problems', 'A. Sharma', 'Academic Press', '450', '599', '25', '0', '30', 'Education', 'book', 'Intermediate', '', 'MPC', 'JEE|JEE Advanced', 'https://images.unsplash.com/photo-1544947950-fa07a98d237f', 'Practice problems for JEE aspirants.'],
  ['Classmate Notebook', '', 'Classmate', '80', '100', '20', '12', '20', 'Stationery', 'stationery', 'Stationery', 'Notebooks', '', '', 'https://images.unsplash.com/photo-1544947950-fa07a98d237f', 'Everyday ruled notebook.'],
];

const DEFAULT_IMAGE_URL = 'https://images.unsplash.com/photo-1544947950-fa07a98d237f?auto=format&fit=crop&q=80&w=600';

// Browser-side validation checks URL syntax and HTTPS. It cannot guarantee the
// remote server will keep the image available or permit hotlinking.
const isValidImageUrl = (value) => {
  if (!value || !value.trim()) return true; // blank cells use the default cover
  try {
    const parsed = new URL(value.trim());
    return parsed.protocol === 'https:' && Boolean(parsed.hostname);
  } catch {
    return false;
  }
};

const downloadTemplate = () => {
  const csv = Papa.unparse([TEMPLATE_HEADERS, ...TEMPLATE_ROWS]);
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'slv-books-template.csv';
  link.click();
  URL.revokeObjectURL(url);
};

const BulkUploadBooks = () => {
  const { bulkAddBooks } = useBooks();
  const toast = useToast();
  const fileInputRef = useRef(null);
  const [uploading, setUploading] = useState(false);

  const handleFileChange = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setUploading(true);

    Papa.parse(file, {
      header: true,
      skipEmptyLines: true,
      complete: async (results) => {
        const validBooks = [];
        let skipped = 0;
        let invalidImageUrls = 0;
        const invalidRows = [];

        results.data.forEach((row, index) => {
          const title = row.title?.trim();
          const author = row.author?.trim();
          const price = Number(row.price);
          const productType = row.productType?.trim() || 'book';
          const imageValue = row.image?.trim() || '';

          if (!title || (productType === 'book' && !author) || !Number.isFinite(price) || price <= 0) {
            skipped += 1;
            invalidRows.push(index + 2); // CSV row number including the header
            return;
          }
          if (!isValidImageUrl(imageValue)) {
            skipped += 1;
            invalidImageUrls += 1;
            invalidRows.push(index + 2);
            return;
          }

          validBooks.push({
            title,
            author,
            company: row.company?.trim() || 'Unknown Publisher',
            price,
            originalPrice: Number(row.originalPrice) || price,
            discountPercentage: Number(row.discountPercentage) || 0,
            gstRate: Math.min(100, Math.max(0, Number(row.gstRate) || 0)),
            stockQuantity: Number(row.stockQuantity) || 0,
            genre: row.genre?.trim() || 'Fiction',
            productType,
            category: row.category?.trim() || '',
            subcategory: row.subcategory?.trim() || '',
            stream: row.stream?.trim() || '',
            exams: (row.exams || '').split('|').map((exam) => exam.trim()).filter(Boolean),
            image: imageValue || DEFAULT_IMAGE_URL,
            description: row.description?.trim() || '',
            rating: 4.5,
            dateAdded: new Date().toISOString().slice(0, 10),
          });
        });

        if (validBooks.length === 0) {
          toast?.show(
            invalidImageUrls > 0
              ? `No valid rows found. ${invalidImageUrls} row(s) have invalid image URLs. Use complete HTTPS image URLs.`
              : 'No valid rows found. Check that title, book author, and a positive price are filled in.',
            'error',
            7000
          );
          setUploading(false);
          if (fileInputRef.current) fileInputRef.current.value = '';
          return;
        }

        try {
          await bulkAddBooks(validBooks);
          toast?.show(
            `Added ${validBooks.length} book${validBooks.length === 1 ? '' : 's'}.` +
            (skipped > 0 ? ` Skipped ${skipped} invalid row${skipped === 1 ? '' : 's'}.` : '') +
            (invalidImageUrls > 0 ? ` ${invalidImageUrls} had invalid image URLs (HTTPS is required).` : '') +
            (invalidRows.length > 0 ? ` Check CSV row${invalidRows.length === 1 ? '' : 's'}: ${invalidRows.slice(0, 12).join(', ')}${invalidRows.length > 12 ? ', …' : ''}.` : '') +
            ' Note: a valid URL can still be unavailable if its host blocks external image use.',
            'success',
            7000
          );
        } catch (err) {
          console.error('Bulk upload failed:', err);
          toast?.show('Something went wrong uploading these books. Please try again.', 'error');
        }

        setUploading(false);
        if (fileInputRef.current) fileInputRef.current.value = '';
      },
      error: (err) => {
        console.error('CSV parse error:', err);
        toast?.show('Could not read that CSV file. Please check the format and try again.', 'error');
        setUploading(false);
        if (fileInputRef.current) fileInputRef.current.value = '';
      },
    });
  };

  return (
    <div className="flex items-center gap-2">
      <button
        type="button"
        onClick={downloadTemplate}
        className="flex items-center gap-1.5 px-3 py-2.5 text-xs font-bold text-gray-600 dark:text-gray-300 hover:text-brandAccent transition-colors"
        title="Download a sample CSV with the expected columns"
      >
        <Download size={14} /> Template
      </button>

      <button
        type="button"
        onClick={() => fileInputRef.current?.click()}
        disabled={uploading}
        className="flex items-center px-4 py-2.5 bg-gray-100 hover:bg-gray-200 dark:bg-darkZinc dark:hover:bg-gray-800 text-gray-700 dark:text-gray-300 rounded-xl font-bold text-sm transition-colors disabled:opacity-60"
      >
        <Upload size={16} className="mr-2" /> {uploading ? 'Uploading…' : 'Bulk Upload (CSV)'}
      </button>
      <input
        ref={fileInputRef}
        type="file"
        accept=".csv"
        onChange={handleFileChange}
        className="hidden"
      />
    </div>
  );
};

export default BulkUploadBooks;
