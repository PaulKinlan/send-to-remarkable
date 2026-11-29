import { useEffect, useState } from "react";
import { zodResolver } from "@hookform/resolvers/zod";
import { useForm } from "react-hook-form";
import * as z from "zod";
import { Link, useLocation } from "wouter";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useToast } from "@/hooks/use-toast";
import { useUser } from "@/hooks/use-user";

const registerFormSchema = z.object({
  email: z.string().email("Please enter a valid email address"),
  password: z
    .string()
    .min(8, "Password must be at least 8 characters")
    .max(256, "Password must be at most 256 characters"),
});

const loginFormSchema = z.object({
  email: z.string().email("Please enter a valid email address"),
  password: z.string().min(1, "Please enter your password"),
});

type RegisterFormData = z.infer<typeof registerFormSchema>;
type LoginFormData = z.infer<typeof loginFormSchema>;

const VERIFIED_MESSAGES: Record<string, { title: string; description: string; destructive?: boolean }> = {
  true: { title: "Email verified", description: "Your email has been verified. You can now log in." },
  expired: {
    title: "Link expired",
    description: "That verification link has expired. Request a new one below.",
    destructive: true,
  },
  invalid: {
    title: "Invalid link",
    description: "That verification link is not valid. Request a new one below.",
    destructive: true,
  },
};

export default function AuthPage() {
  const { login, register, resendVerification } = useUser();
  const [isLoading, setIsLoading] = useState(false);
  const [activeTab, setActiveTab] = useState("login");
  const [pendingEmail, setPendingEmail] = useState<string | null>(null);
  const { toast } = useToast();
  const [, setLocation] = useLocation();

  useEffect(() => {
    const status = new URLSearchParams(window.location.search).get("verified");
    const msg = status ? VERIFIED_MESSAGES[status] : undefined;
    if (msg) {
      toast({ title: msg.title, description: msg.description, variant: msg.destructive ? "destructive" : "default" });
      setLocation("/dashboard", { replace: true });
      setActiveTab("login");
    }
  }, [toast, setLocation]);

  const registerForm = useForm<RegisterFormData>({
    resolver: zodResolver(registerFormSchema),
    defaultValues: { email: "", password: "" },
  });

  const loginForm = useForm<LoginFormData>({
    resolver: zodResolver(loginFormSchema),
    defaultValues: { email: "", password: "" },
  });

  async function onLoginSubmit(values: LoginFormData) {
    setIsLoading(true);
    try {
      await login(values);
    } catch (err) {
      if (err instanceof Error && /verify your email/i.test(err.message)) setPendingEmail(values.email);
    } finally {
      setIsLoading(false);
    }
  }

  async function onRegisterSubmit(values: RegisterFormData) {
    setIsLoading(true);
    try {
      const result = await register(values);
      if (result.requiresVerification) {
        setPendingEmail(values.email);
        setActiveTab("login");
        loginForm.setValue("email", values.email);
        registerForm.reset();
      }
    } catch {
      /* toast already shown */
    } finally {
      setIsLoading(false);
    }
  }

  async function onResend() {
    if (!pendingEmail) return;
    setIsLoading(true);
    try {
      await resendVerification({ email: pendingEmail });
    } catch {
      /* toast already shown */
    } finally {
      setIsLoading(false);
    }
  }

  return (
    <div className="min-h-screen flex items-center justify-center bg-background">
      <Card className="w-full max-w-md mx-4">
        <CardHeader>
          <CardTitle>
            <Link href="/">SendVia me</Link>
          </CardTitle>
          <CardDescription>Send documents to your reMarkable tablet via email.</CardDescription>
        </CardHeader>
        <CardContent>
          {pendingEmail && (
            <div className="mb-4 p-4 bg-muted rounded-md text-sm space-y-2" role="status">
              <p>
                Please verify <span className="font-medium">{pendingEmail}</span> before logging in. Check your inbox
                for the verification link.
              </p>
              <Button variant="outline" size="sm" onClick={onResend} disabled={isLoading}>
                Resend verification email
              </Button>
            </div>
          )}

          <Tabs value={activeTab} onValueChange={setActiveTab}>
            <TabsList className="grid w-full grid-cols-2">
              <TabsTrigger value="login">Login</TabsTrigger>
              <TabsTrigger value="register">Register</TabsTrigger>
            </TabsList>

            <TabsContent value="login">
              <Form {...loginForm}>
                <form onSubmit={loginForm.handleSubmit(onLoginSubmit)} className="space-y-4">
                  <FormField
                    control={loginForm.control}
                    name="email"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>Email</FormLabel>
                        <FormControl>
                          <Input type="email" autoComplete="email" {...field} />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                  <FormField
                    control={loginForm.control}
                    name="password"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>Password</FormLabel>
                        <FormControl>
                          <Input type="password" autoComplete="current-password" {...field} />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                  <Button type="submit" className="w-full" disabled={isLoading}>
                    Login
                  </Button>
                </form>
              </Form>
            </TabsContent>
            <TabsContent value="register">
              <Form {...registerForm}>
                <form onSubmit={registerForm.handleSubmit(onRegisterSubmit)} className="space-y-4">
                  <FormField
                    control={registerForm.control}
                    name="email"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>Email</FormLabel>
                        <FormControl>
                          <Input type="email" autoComplete="email" {...field} />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                  <FormField
                    control={registerForm.control}
                    name="password"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>Password</FormLabel>
                        <FormControl>
                          <Input type="password" autoComplete="new-password" {...field} />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                  <p className="text-xs text-muted-foreground">
                    Only email sent from this address can be delivered to your reMarkable.
                  </p>
                  <Button type="submit" className="w-full" disabled={isLoading}>
                    Register
                  </Button>
                </form>
              </Form>
            </TabsContent>
          </Tabs>
        </CardContent>
      </Card>
    </div>
  );
}
