const pool = require('../config/db');
const bcrypt = require('bcrypt');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const path = require('path');


const JWT_SECRET =
  '4f7d2a8e1b3c9f6a5d0e2b8c7a1d5f3e9b2c6a8d1f4e7c3b9a5d2e8f1c6a4b7';
const JWT_REFRESH_SECRET =
  '9b3a7e2d5c8f1a4b6d9e3c7a2b5d8f1c4e9a6b3d7e2c5a8f1b4d9';

const authController = {
  /* ============================================================
     LOGIN  (checks admins table first, then employees)
  ============================================================ */
  login: async (req, res) => {
    try {
      const { email, password } = req.body;

      if (!email || !password) {
        return res.status(400).json({
          success: false,
          error: 'Email and password are required'
        });
      }

      // 1️⃣ Try admins table first
      const [admins] = await pool.execute(
        'SELECT * FROM admins WHERE email = ?',
        [email]
      );

      if (admins.length > 0) {
        const admin = admins[0];
        const valid = await bcrypt.compare(password, admin.password);
        if (!valid) {
          return res.status(401).json({
            success: false,
            error: 'Invalid credentials'
          });
        }

        const accessToken = jwt.sign(
          {
            id: admin.id,
            email: admin.email,
            level: admin.level,
            designation: admin.designation,
            userType: 'admin'
          },
          JWT_SECRET,
          { expiresIn: '15m' }
        );

        const refreshToken = jwt.sign(
          { email: admin.email, userType: 'admin' },
          JWT_REFRESH_SECRET,
          { expiresIn: '7d' }
        );

        res.cookie('jwt', refreshToken, {
          httpOnly: true,
          secure: true,
          sameSite: 'None',
          maxAge: 7 * 24 * 60 * 60 * 1000
        });

        const {
          password: _,
          reset_token,
          reset_token_expiration,
          ...adminData
        } = admin;

        return res.json({
          success: true,
          accessToken,
          userType: 'admin',
          employee: adminData
        });
      }

      // 2️⃣ Fall back to employees
      const [employees] = await pool.execute(
        'SELECT * FROM employees WHERE email = ?',
        [email]
      );

      if (employees.length === 0) {
        return res.status(401).json({
          success: false,
          error: 'Invalid credentials'
        });
      }

      const employee = employees[0];
      const isPasswordValid = await bcrypt.compare(password, employee.password);

      if (!isPasswordValid) {
        return res.status(401).json({
          success: false,
          error: 'Invalid credentials'
        });
      }

      const accessToken = jwt.sign(
        {
          id: employee.id,
          email: employee.email,
          level: employee.level,
          designation: employee.designation,
          userType: 'employee'
        },
        JWT_SECRET,
        { expiresIn: '15m' }
      );

      const refreshToken = jwt.sign(
        { email: employee.email, userType: 'employee' },
        JWT_REFRESH_SECRET,
        { expiresIn: '7d' }
      );

      res.cookie('jwt', refreshToken, {
        httpOnly: true,
        secure: true,
        sameSite: 'None',
        maxAge: 7 * 24 * 60 * 60 * 1000
      });

      const { password: _, ...employeeData } = employee;
      employeeData.photo = employeeData.photo
        ? `${req.protocol}://${req.get('host')}/uploads/${path.basename(employeeData.photo)}`
        : null;

      res.json({
        success: true,
        accessToken,
        userType: 'employee',
        employee: employeeData
      });
    } catch (error) {
      console.error('Login Error:', error);
      res.status(500).json({
        success: false,
        error: 'Internal server error'
      });
    }
  },

  /* ============================================================
     REFRESH
  ============================================================ */
  refresh: (req, res) => {
    const cookies = req.cookies;
    if (!cookies?.jwt)
      return res.status(401).json({ success: false, error: 'Unauthorized' });

    const refreshToken = cookies.jwt;

    jwt.verify(
      refreshToken,
      process.env.JWT_REFRESH_SECRET,
      async (err, decoded) => {
        if (err) return res.status(403).json({ success: false, error: 'Forbidden' });

        try {
          // Route based on userType in the refresh token
          const table = decoded.userType === 'admin' ? 'admins' : 'employees';

          const [rows] = await pool.execute(
            `SELECT id, email, level, designation FROM ${table} WHERE email = ?`,
            [decoded.email]
          );

          if (rows.length === 0) {
            return res.status(401).json({ success: false, error: 'Unauthorized' });
          }

          const user = rows[0];
          const accessToken = jwt.sign(
            {
              id: user.id,
              email: user.email,
              level: user.level,
              designation: user.designation,
              userType: decoded.userType
            },
            process.env.JWT_SECRET,
            { expiresIn: '15m' }
          );

          res.json({ success: true, accessToken });
        } catch (e) {
          console.error('Refresh Error:', e);
          res.status(500).json({ success: false, error: 'Internal server error' });
        }
      }
    );
  },

  /* ============================================================
     LOGOUT
  ============================================================ */
  logout: (req, res) => {
    const cookies = req.cookies;
    if (!cookies?.jwt) return res.sendStatus(204);
    res.clearCookie('jwt', {
      httpOnly: true,
      secure: true,
      sameSite: 'None'
    });
    res.json({ success: true, message: 'Logout successful' });
  },

  /* ============================================================
     GET PROFILE  (admin or employee based on JWT userType)
  ============================================================ */
  getProfile: async (req, res) => {
    try {
      if (req.employee.userType === 'admin') {
        const [rows] = await pool.execute(
          `SELECT id, company_name, name, designation, level, email, phone,
                  created_at, updated_at
           FROM admins WHERE id = ?`,
          [req.employee.id]
        );
        if (rows.length === 0)
          return res.status(404).json({ success: false, error: 'Admin not found' });

        return res.json({ success: true, admin: rows[0] });
      }

      // employee
      const [employees] = await pool.execute(
        `SELECT 
          id, name, designation, level, email, age, identity_id, 
          photo, contact_number, house_address, date_of_birth, 
          team_name, reporting_manager, total_leave, sick_leave, 
          vacation_leave, father_name, mother_name, joining_date, 
          current_project, appraisal_points
         FROM employees 
         WHERE id = ?`,
        [req.employee.id]
      );

      if (employees.length === 0) {
        return res.status(404).json({ success: false, error: 'Employee not found' });
      }

      const employee = employees[0];
      employee.photo = employee.photo
        ? `${req.protocol}://${req.get('host')}/uploads/${path.basename(employee.photo)}`
        : null;

      res.json({ success: true, employee });
    } catch (error) {
      console.error('Get Profile Error:', error);
      res.status(500).json({ success: false, error: 'Internal server error' });
    }
  },

  /* ============================================================
     FORGOT PASSWORD (searches both tables)
  ============================================================ */
  forgotPassword: async (req, res) => {
    try {
      const { email } = req.body;
      if (!email) {
        return res.status(400).json({ success: false, error: 'Email is required' });
      }

      // Check admins first
      const [admins] = await pool.execute(
        'SELECT id FROM admins WHERE email = ?',
        [email]
      );

      if (admins.length > 0) {
        const token = crypto.randomBytes(32).toString('hex');
        const expiration = new Date(Date.now() + 3600000);

        await pool.execute(
          'UPDATE admins SET reset_token = ?, reset_token_expiration = ? WHERE email = ?',
          [token, expiration, email]
        );

        const resetLink = `${req.protocol}://${req.get('host')}/reset-password/${token}`;
        console.log(`🔗 Admin reset link: ${resetLink}`);

        return res.json({
          success: true,
          message: 'Password reset link sent (simulated)',
          token,
          resetLink
        });
      }

      // Then employees
      const [employees] = await pool.execute(
        'SELECT id FROM employees WHERE email = ?',
        [email]
      );

      if (employees.length === 0) {
        return res.status(404).json({ success: false, error: 'No user found with that email' });
      }

      const token = crypto.randomBytes(32).toString('hex');
      const expiration = new Date(Date.now() + 3600000);

      await pool.execute(
        'UPDATE employees SET reset_token = ?, reset_token_expiration = ? WHERE email = ?',
        [token, expiration, email]
      );

      const resetLink = `${req.protocol}://${req.get('host')}/reset-password/${token}`;
      console.log(`🔗 Employee reset link: ${resetLink}`);

      res.json({
        success: true,
        message: 'Password reset link sent (simulated)',
        token,
        resetLink
      });

    } catch (error) {
      console.error('Forgot Password Error:', error);
      res.status(500).json({ success: false, error: 'Internal server error' });
    }
  },

  /* ============================================================
     RESET PASSWORD (searches both tables)
  ============================================================ */
  resetPassword: async (req, res) => {
    try {
      const { token } = req.params;
      const { newPassword } = req.body;

      if (!token || !newPassword) {
        return res.status(400).json({ success: false, error: 'Token and new password are required' });
      }

      // Try admins first
      const [admins] = await pool.execute(
        'SELECT * FROM admins WHERE reset_token = ? AND reset_token_expiration > NOW()',
        [token]
      );

      if (admins.length > 0) {
        const hashedPassword = await bcrypt.hash(newPassword, 10);
        await pool.execute(
          'UPDATE admins SET password = ?, reset_token = NULL, reset_token_expiration = NULL WHERE reset_token = ?',
          [hashedPassword, token]
        );
        return res.json({ success: true, message: 'Password reset successful' });
      }

      // Then employees
      const [employees] = await pool.execute(
        'SELECT * FROM employees WHERE reset_token = ? AND reset_token_expiration > NOW()',
        [token]
      );

      if (employees.length === 0) {
        return res.status(400).json({ success: false, error: 'Invalid or expired token' });
      }

      const hashedPassword = await bcrypt.hash(newPassword, 10);
      await pool.execute(
        'UPDATE employees SET password = ?, reset_token = NULL, reset_token_expiration = NULL WHERE reset_token = ?',
        [hashedPassword, token]
      );

      res.json({ success: true, message: 'Password reset successful' });

    } catch (error) {
      console.error('Reset Password Error:', error);
      res.status(500).json({ success: false, error: 'Internal server error' });
    }
  },

  /* ============================================================
     REGISTER ADMIN  → INSERT INTO admins
  ============================================================ */
  registerAdmin: async (req, res) => {
    try {
      const {
        company_name,
        name,
        designation,
        email,
        phone,
        password,
        confirm_password
      } = req.body;

      if (!company_name || !name || !designation || !email || !phone || !password) {
        return res.status(400).json({
          success: false,
          error: 'Company name, name, designation, email, phone, and password are required'
        });
      }

      if (confirm_password && password !== confirm_password) {
        return res.status(400).json({
          success: false,
          error: 'Passwords do not match'
        });
      }

      const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
      if (!emailRegex.test(email)) {
        return res.status(400).json({
          success: false,
          error: 'Invalid email format'
        });
      }

      if (!/^[0-9+\-\s()]{6,20}$/.test(phone)) {
        return res.status(400).json({
          success: false,
          error: 'Invalid phone number'
        });
      }

      if (password.length < 8) {
        return res.status(400).json({
          success: false,
          error: 'Password must be at least 8 characters long'
        });
      }
      if (!/(?=.*[A-Za-z])(?=.*\d)/.test(password)) {
        return res.status(400).json({
          success: false,
          error: 'Password must contain at least one letter and one number'
        });
      }

      // Duplicate check across BOTH tables
      const [existingAdmin] = await pool.execute(
        'SELECT id FROM admins WHERE email = ?',
        [email]
      );
      const [existingEmp] = await pool.execute(
        'SELECT id FROM employees WHERE email = ?',
        [email]
      );

      if (existingAdmin.length > 0 || existingEmp.length > 0) {
        return res.status(409).json({
          success: false,
          error: 'An account with this email already exists'
        });
      }

      const hashedPassword = await bcrypt.hash(password, 10);

      const [result] = await pool.execute(
        `INSERT INTO admins
          (company_name, name, designation, email, phone, password, level)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
          company_name,
          name,
          designation,
          email,
          phone,
          hashedPassword,
          'admin'
        ]
      );

      const [rows] = await pool.execute(
        `SELECT id, company_name, name, designation, level, email, phone,
                created_at
         FROM admins WHERE id = ?`,
        [result.insertId]
      );

      res.status(201).json({
        success: true,
        message: 'Admin registered successfully',
        admin: rows[0]
      });

    } catch (error) {
      console.error('Register Admin Error:', error);

      if (error.code === 'ER_DUP_ENTRY') {
        return res.status(409).json({
          success: false,
          error: 'An account with this email already exists'
        });
      }

      res.status(500).json({
        success: false,
        error: 'Internal server error'
      });
    }
  }
};

module.exports = authController;
