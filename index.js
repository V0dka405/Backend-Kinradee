// ============================================================
// server/index.js – Express + MongoDB REST API (ES Modules Version)
// KinRaiDee Backend Server 2026 - FIXED VERSION
// ============================================================
import express from 'express';
import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import cors from 'cors';
import dotenv from 'dotenv';
import { v2 as cloudinary } from 'cloudinary';
import { CloudinaryStorage } from 'multer-storage-cloudinary';
import multer from 'multer';

import { 
  Restaurant, User, Review, VideoReview, UserHistory, UserFavorite, Post
} from './models/index.js'; 

dotenv.config();

const app = express();
const PORT = process.env.PORT || 5000;
const JWT_SECRET = process.env.JWT_SECRET || 'kinraidee_secret_key';

// ─── Middleware ───────────────────────────────────────────────
app.use(cors());
app.use(express.json());

// ─── MongoDB Connection ───────────────────────────────────────
mongoose.connect(process.env.MONGO_URI || 'mongodb://localhost:27017/kinraidee')
  .then(() => console.log('MongoDB connected ไม่มีปัญหา'))
  .catch(err => console.error('MongoDB error: เปิดเน็ตยัง', err));

// ─── Helper: Sanitize Category ────────────────────────────────
const VALID_CATEGORIES = ['Street Food', 'Noodles', 'Rice Dishes', 'Cafe', 'Japanese', 'Korean', 'Western', 'Dessert'];

const sanitizeCategory = (cat) => {
  if (!cat) return 'Street Food';
  const found = VALID_CATEGORIES.find(c => c.toLowerCase() === cat.toLowerCase());
  return found || 'Street Food';
};

// ─── Helper: Sanitize PriceLevel ─────────────────────────────
const sanitizePriceLevel = (level) => {
  const num = Number(level);
  if ([1, 2, 3, 4].includes(num)) return num;
  return 2; // default
};

// ─── Auth Middleware ──────────────────────────────────────────
const authMiddleware = (req, res, next) => {
  const token = req.headers.authorization?.split(' ')[1];
  if (!token) return res.status(401).json({ message: 'Unauthorized' });
  try {
    req.user = jwt.verify(token, JWT_SECRET);
    next();
  } catch {
    res.status(401).json({ message: 'Invalid token' });
  }
};

// ============================================================
// AUTH Routes
// ============================================================

app.post('/api/auth/signup', async (req, res) => {
  try {
    const { name, email, password } = req.body;
    const exists = await User.findOne({ email });
    if (exists) return res.status(400).json({ message: 'Email already in use' });

    const passwordHash = await bcrypt.hash(password, 10);
    const user = await User.create({ name, email, passwordHash });
    const token = jwt.sign({ id: user._id }, JWT_SECRET, { expiresIn: '30d' });
    res.status(201).json({ token, user: { id: user._id, name: user.name, email: user.email } });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

app.post('/api/auth/login', async (req, res) => {
  try {
    const { email, password } = req.body;
    const user = await User.findOne({ email });
    if (!user) return res.status(404).json({ message: 'User not found' });

    const valid = await bcrypt.compare(password, user.passwordHash);
    if (!valid) return res.status(401).json({ message: 'Invalid password' });

    const token = jwt.sign({ id: user._id }, JWT_SECRET, { expiresIn: '30d' });
    res.json({ token, user: { id: user._id, name: user.name, email: user.email } });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// ============================================================
// USER Profile Routes
// ============================================================

app.get('/api/users/me', authMiddleware, async (req, res) => {
  try {
    const user = await User.findById(req.user.id).select('-passwordHash');
    if (!user) return res.status(404).json({ message: 'User not found' });
    res.json({ id: user._id, name: user.name, email: user.email, avatarUrl: user.avatarUrl });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

app.put('/api/users/me', authMiddleware, async (req, res) => {
  try {
    const { name } = req.body;
    const user = await User.findByIdAndUpdate(
      req.user.id,
      { name },
      { new: true }
    ).select('-passwordHash');
    res.json({ id: user._id, name: user.name, email: user.email, avatarUrl: user.avatarUrl });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

app.get('/api/users/me/review-count', authMiddleware, async (req, res) => {
  try {
    const count = await Review.countDocuments({ user: req.user.id });
    res.json({ count });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// ============================================================
// RESTAURANT Routes
// ============================================================

app.get('/api/restaurants', async (req, res) => {
  try {
    const { category, priceLevel, lat, lng } = req.query;
    const page = parseInt(req.query.page) || 1;
    const limit = parseInt(req.query.limit) || 20;
    const radius = parseInt(req.query.radius) || 5000;
    
    const latitude = parseFloat(lat);
    const longitude = parseFloat(lng);

    if (process.env.GOOGLE_PLACES_API_KEY && !isNaN(latitude) && !isNaN(longitude)) {
      try {
        const apiKey = process.env.GOOGLE_PLACES_API_KEY;
        let placeType = 'restaurant';
        if (category && category.toLowerCase() === 'cafe') {
            placeType = 'cafe';
        }
        
        const keywordParam = category ? `&keyword=${encodeURIComponent(category)}` : '';
        const url = `https://maps.googleapis.com/maps/api/place/nearbysearch/json?location=${latitude},${longitude}&radius=${radius}&type=${placeType}${keywordParam}&key=${apiKey}`;
        
        const response = await fetch(url);
        const data = await response.json();
        
        if (data.status === 'OK' || data.status === 'ZERO_RESULTS') {
          const results = data.results || [];
          
          let googleRestaurants = results.map(place => ({
            _id: place.place_id,
            name: place.name,
            rating: place.rating || 0,
            reviewCount: place.user_ratings_total || 0,
            priceLevel: place.price_level || 0,
            category: sanitizeCategory(category), // ✅ sanitize แล้ว
            address: place.vicinity || '',
            location: {
              type: 'Point',
              coordinates: [place.geometry.location.lng, place.geometry.location.lat]
            },
            imageUrl: place.photos && place.photos.length > 0 
              ? `https://maps.googleapis.com/maps/api/place/photo?maxwidth=400&photoreference=${place.photos[0].photo_reference}&key=${apiKey}`
              : ''
          }));

          if (priceLevel) {
            googleRestaurants = googleRestaurants.filter(r => r.priceLevel === Number(priceLevel));
          }

          const total = googleRestaurants.length;
          const startIndex = (page - 1) * limit;
          const paginatedRestaurants = googleRestaurants.slice(startIndex, startIndex + limit);

          if (total > 0) {
            return res.json({ 
              source: 'google',
              restaurants: paginatedRestaurants, 
              total: total, 
              page: page, 
              pages: Math.ceil(total / limit)
            });
          }
        } else {
          console.error('Google API Status Error:', data.status, data.error_message);
        }
      } catch (apiErr) {
        console.error('Google Places API fetch error:', apiErr);
      }
    }

    const query = {};
    if (category) query.category = new RegExp(category, 'i');
    if (priceLevel) query.priceLevel = Number(priceLevel);

    if (!isNaN(latitude) && !isNaN(longitude)) {
      query.location = {
        $near: {
          $geometry: { type: 'Point', coordinates: [longitude, latitude] },
          $maxDistance: radius,
        },
      };
    }

    const restaurants = await Restaurant.find(query)
      .select('-menu')
      .skip((page - 1) * limit)
      .limit(limit);

    const total = await Restaurant.countDocuments(query);

    res.json({ 
      source: 'database',
      restaurants, 
      total, 
      page: page, 
      pages: Math.ceil(total / limit) 
    });

  } catch (err) {
    console.error('Final Error:', err);
    res.status(500).json({ message: err.message });
  }
});

app.get('/api/restaurants/random-category', (req, res) => {
  try {
    const randomCategory = VALID_CATEGORIES[Math.floor(Math.random() * VALID_CATEGORIES.length)];
    res.json({ category: randomCategory });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

app.get('/api/restaurants/:id', async (req, res) => {
  try {
    const restaurant = await Restaurant.findById(req.params.id);
    if (!restaurant) return res.status(404).json({ message: 'Not found' });
    res.json(restaurant);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// ============================================================
// REVIEW Routes
// ============================================================

app.get('/api/restaurants/:id/reviews', async (req, res) => {
  try {
    const restaurantId = req.params.id;
    let restaurantDocId = restaurantId;

    const isValidMongoId = /^[0-9a-fA-F]{24}$/.test(restaurantId);
    if (!isValidMongoId) {
      const restaurant = await Restaurant.findOne({ externalId: restaurantId });
      if (!restaurant) {
        return res.json([]);
      }
      restaurantDocId = restaurant._id;
    }

    const reviews = await Review.find({ restaurant: restaurantDocId })
      .populate('user', 'name avatarUrl')
      .sort('-createdAt')
      .limit(50);
    res.json(reviews);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

app.post('/api/restaurants/:id/reviews', authMiddleware, async (req, res) => {
  try {
    const { rating, comment, restaurantData } = req.body;
    const restaurantId = req.params.id;

    if (!rating || !comment || !comment.trim()) {
      return res.status(400).json({ 
        error: 'VALIDATION_ERROR',
        message: 'rating และ comment เป็นข้อมูลจำเป็น' 
      });
    }

    if (rating < 1 || rating > 5) {
      return res.status(400).json({ 
        error: 'INVALID_RATING',
        message: 'rating ต้องอยู่ระหว่าง 1-5' 
      });
    }

    let restaurantDocId = restaurantId;
    const isValidMongoId = /^[0-9a-fA-F]{24}$/.test(restaurantId);

    if (!isValidMongoId) {
      let restaurant = await Restaurant.findOne({ externalId: restaurantId });
      
      if (!restaurant) {
        let locationData = { type: 'Point', coordinates: [100.5, 13.5] };
        if (restaurantData?.location && restaurantData.location.lng && restaurantData.location.lat) {
          locationData = { type: 'Point', coordinates: [restaurantData.location.lng, restaurantData.location.lat] };
        }

        restaurant = await Restaurant.create({
          externalId: restaurantId,
          name: restaurantData?.name || 'Temporary Restaurant',
          category: sanitizeCategory(restaurantData?.category), // ✅ sanitize แล้ว
          address: restaurantData?.address || 'Google Places Location',
          priceLevel: sanitizePriceLevel(restaurantData?.priceLevel), // ✅ sanitize แล้ว
          rating: 0,
          reviewCount: 0,
          location: locationData
        });
      }
      restaurantDocId = restaurant._id;
    } else {
      const restaurant = await Restaurant.findById(restaurantDocId);
      if (!restaurant) {
        return res.status(404).json({ message: 'Restaurant not found in database' });
      }
    }

    const review = await Review.create({
      restaurant: restaurantDocId,
      user: req.user.id,
      rating: Number(rating),
      comment: comment.trim(),
    });

    await review.populate('user', 'name avatarUrl');

    res.status(201).json({
      message: 'Review created successfully',
      review,
      success: true
    });

  } catch (err) {
    console.error('❌ Review creation error:', err);
    res.status(500).json({ 
      error: 'REVIEW_ERROR',
      message: err.message || 'เกิดข้อผิดพลาดในการสร้างรีวิว',
      details: process.env.NODE_ENV === 'development' ? err.stack : undefined
    });
  }
});

// ============================================================
// USER Routes
// ============================================================

app.get('/api/users/me/history', authMiddleware, async (req, res) => {
  try {
    const history = await UserHistory.find({ user: req.user.id })
      .populate('restaurant', 'name imageUrl address rating priceLevel category')
      .sort('-createdAt')
      .limit(30);
    res.json(history);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

app.post('/api/users/me/history', authMiddleware, async (req, res) => {
  try {
    const { restaurantId, action } = req.body;
    const entry = await UserHistory.create({ user: req.user.id, restaurant: restaurantId, action });
    res.status(201).json(entry);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

app.get('/api/users/me/favorites', authMiddleware, async (req, res) => {
  try {
    const favorites = await UserFavorite.find({ user: req.user.id })
      .populate('restaurant')
      .sort('-createdAt');
    
    const restaurantData = favorites.map(f => {
      if (f.restaurant) {
        return {
          _id: f.restaurant._id,
          name: f.restaurant.name,
          rating: f.restaurant.rating || 0,
          reviewCount: f.restaurant.reviewCount || 0,
          priceLevel: f.restaurant.priceLevel || 2,
          category: f.restaurant.category || 'Street Food',
          address: f.restaurant.address || '',
          imageUrl: f.restaurant.imageUrl || 'https://picsum.photos/400',
          description: f.restaurant.description || '',
          distance: f.restaurant.distance || 'ใกล้คุณ',
          location: f.restaurant.location
        };
      }
      return null;
    }).filter(Boolean);
    
    res.json(restaurantData);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

app.post('/api/users/me/favorites/:restaurantId', authMiddleware, async (req, res) => {
  try {
    const { restaurantId } = req.params;
    const { restaurantData } = req.body;
    
    let restaurantDocId = null;
    const isValidMongoId = /^[0-9a-fA-F]{24}$/.test(restaurantId);
    
    if (isValidMongoId) {
      restaurantDocId = restaurantId;
    } else if (restaurantData) {
      let restaurant = await Restaurant.findOne({ externalId: restaurantId });
      
      if (!restaurant) {
        restaurant = await Restaurant.findOne({ 
          name: restaurantData.name, 
          address: restaurantData.address 
        });
      }
      
      if (!restaurant) {
        let locationData = {
          type: 'Point',
          coordinates: [100.5, 13.5]
        };
        
        if (restaurantData.location && Array.isArray(restaurantData.location.coordinates)) {
          locationData = restaurantData.location;
        } else if (restaurantData.location && restaurantData.location.lng && restaurantData.location.lat) {
          locationData = {
            type: 'Point',
            coordinates: [restaurantData.location.lng, restaurantData.location.lat]
          };
        }
        
        restaurant = await Restaurant.create({
          externalId: restaurantId,
          name: restaurantData.name,
          rating: restaurantData.rating || 0,
          reviewCount: restaurantData.reviewCount || 0,
          priceLevel: sanitizePriceLevel(restaurantData.priceLevel), // ✅ sanitize แล้ว
          category: sanitizeCategory(restaurantData.category),       // ✅ sanitize แล้ว
          address: restaurantData.address || '',
          imageUrl: restaurantData.imageUrl || '',
          description: restaurantData.description || '',
          location: locationData
        });
      } else {
        if (!restaurant.externalId) {
          restaurant.externalId = restaurantId;
          await restaurant.save();
        }
      }
      restaurantDocId = restaurant._id;
    } else {
      return res.status(400).json({ message: 'Invalid restaurant ID or data' });
    }
    
    const existing = await UserFavorite.findOne({ 
      user: req.user.id, 
      restaurant: restaurantDocId
    });
    
    if (existing) {
      await existing.deleteOne();
      return res.json({ saved: false, message: 'Removed from favorites' });
    }
    
    await UserFavorite.create({ 
      user: req.user.id, 
      restaurant: restaurantDocId
    });
    
    res.json({ saved: true, message: 'Added to favorites' });
  } catch (err) {
    console.error('Favorite error:', err);
    res.status(500).json({ message: err.message });
  }
});

// ============================================================
// COMMUNITY (Posts) Routes
// ============================================================

app.get('/api/posts', async (req, res) => {
  try {
    const posts = await Post.find()
      .populate('user', 'name avatarUrl')
      .sort('-createdAt')
      .limit(50);
    res.json(posts);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

app.post('/api/posts', authMiddleware, async (req, res) => {
  try {
    const { title, body, tag } = req.body;
    if (!title || !body) {
      return res.status(400).json({ message: 'Title and body are required' });
    }
    const post = await Post.create({ user: req.user.id, title, body, tag });
    await post.populate('user', 'name avatarUrl');
    res.status(201).json(post);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

app.delete('/api/posts/:id', authMiddleware, async (req, res) => {
  try {
    const post = await Post.findById(req.params.id);
    if (!post) return res.status(404).json({ message: 'Post not found' });
    if (post.user.toString() !== req.user.id) {
      return res.status(403).json({ message: 'Not authorized to delete this post' });
    }
    await post.deleteOne();
    res.json({ message: 'Post removed' });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// ============================================================
// VIDEO Routes (Cloudinary)
// ============================================================

cloudinary.config({
  cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET
});

const storage = new CloudinaryStorage({
  cloudinary: cloudinary,
  params: {
    folder: 'kinraidee_videos',
    resource_type: 'video',
    allowed_formats: ['mp4', 'mov', 'avi']
  }
});

const upload = multer({ storage: storage });

app.get('/api/videos', async (req, res) => {
  try {
    const videos = await VideoReview.find()
      .populate('user', 'name avatarUrl')
      .populate('restaurant', 'name')
      .sort('-createdAt')
      .limit(50);
    res.json(videos);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

app.post('/api/videos', authMiddleware, upload.single('video'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ message: 'No video file provided' });
    
    const { restaurantId, caption } = req.body;
    let restaurantDocId = null;

    if (restaurantId) {
      const isValidMongoId = /^[0-9a-fA-F]{24}$/.test(restaurantId);
      if (isValidMongoId) {
        restaurantDocId = restaurantId;
      } else {
        const restaurant = await Restaurant.findOne({ externalId: restaurantId });
        if (restaurant) restaurantDocId = restaurant._id;
      }
    }
    
    const videoReview = await VideoReview.create({
      user: req.user.id,
      restaurant: restaurantDocId || null,
      videoUrl: req.file.path,
      publicId: req.file.filename,
      caption: caption || ''
    });

    await videoReview.populate('user', 'name avatarUrl');
    res.status(201).json(videoReview);
  } catch (err) {
    console.error('Video upload error:', err);
    res.status(500).json({ message: err.message });
  }
});

app.delete('/api/videos/:id', authMiddleware, async (req, res) => {
  try {
    const video = await VideoReview.findById(req.params.id);
    if (!video) return res.status(404).json({ message: 'Video not found' });
    if (video.user.toString() !== req.user.id) {
      return res.status(403).json({ message: 'Not authorized to delete this video' });
    }
    if (video.publicId) {
      await cloudinary.uploader.destroy(video.publicId, { resource_type: 'video' });
    }
    await video.deleteOne();
    res.json({ message: 'Video removed successfully' });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// ─── Health Check ─────────────────────────────────────────
app.get('/health', (req, res) => {
  res.json({ status: 'OK', timestamp: new Date().toISOString() });
});

// ─── RENDER RUNNING BACKEND ───────────────────────────────
app.listen(PORT, '0.0.0.0', () => {
  console.log(`เข้าได้แล้วจ้า Server running on http://0.0.0.0:${PORT}`);
});

export default app;
